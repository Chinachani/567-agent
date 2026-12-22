"""Read a single user-approved ScreenCast stream. All I/O is on inherited pipes."""
import hashlib
import json
import os
import queue
import secrets
import struct
import sys
import threading
import time

import gi

gi.require_version('Gst', '1.0')
from gi.repository import Gio, GLib, Gst

PORTAL = 'org.freedesktop.portal.Desktop'
ROOT = '/org/freedesktop/portal/desktop'
SCREENCAST = 'org.freedesktop.portal.ScreenCast'
REMOTE = 'org.freedesktop.portal.RemoteDesktop'


def packet(data):
    sys.stdout.buffer.write(struct.pack('>I', len(data)))
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def status(result, **fields):
    packet(json.dumps(dict(result=result, **fields)).encode())


def request(bus, owner, method, signature, args, options, interface=SCREENCAST):
    # Subscribe first: restored requests can complete before the method returns.
    handle = 'agent567_' + secrets.token_hex(16)
    sender = bus.get_unique_name()[1:].replace('.', '_')
    path = f'{ROOT}/request/{sender}/{handle}'
    loop = GLib.MainLoop()
    response = []

    def receive(_bus, _sender, _path, _interface, _signal, parameters):
        response.extend(parameters.unpack())
        loop.quit()

    subscription = bus.signal_subscribe(owner, 'org.freedesktop.portal.Request', 'Response', path,
                                        None, Gio.DBusSignalFlags.NONE, receive)
    try:
        options['handle_token'] = GLib.Variant('s', handle)
        result = bus.call_sync(owner, ROOT, interface, method, GLib.Variant(signature, (*args, options)),
                               GLib.VariantType('(o)'), Gio.DBusCallFlags.NONE, 10000, None)
        if result.unpack()[0] != path:
            raise RuntimeError('Unexpected request path')
        loop.run()
    finally:
        bus.signal_unsubscribe(subscription)
    if response[0] != 0:
        status('cancelled' if response[0] == 1 else 'failed')
        raise SystemExit(1)
    return response[1]


def video_source(bus, owner, saved, cursor_modes, mode):
    interface = REMOTE if mode == '--agent' else SCREENCAST
    session = request(bus, owner, 'CreateSession', '(a{sv})', (), {
        'session_handle_token': GLib.Variant('s', 'agent567_' + secrets.token_hex(16)),
    }, interface)['session_handle']
    # The portal can revoke a session while the desktop is static or the output pipe is blocked.
    bus.signal_subscribe(owner, 'org.freedesktop.portal.Session', 'Closed', session,
                         None, Gio.DBusSignalFlags.NONE, lambda *_: os._exit(0))
    options = {'types': GLib.Variant('u', 1), 'multiple': GLib.Variant('b', False)}
    if mode == '--agent':
        # One transient session owns both the selected stream and its input coordinates.
        request(bus, owner, 'SelectDevices', '(oa{sv})', (session,), {'types': GLib.Variant('u', 3)}, REMOTE)
    elif mode == '--mobile':
        options['persist_mode'] = GLib.Variant('u', 2)
        if cursor_modes & 2:
            options['cursor_mode'] = GLib.Variant('u', 2)
        if saved:
            options['restore_token'] = GLib.Variant('s', saved)
    request(bus, owner, 'SelectSources', '(oa{sv})', (session,), options)
    grant = request(bus, owner, 'Start', '(osa{sv})', (session, ''), {}, interface)
    streams = grant['streams']
    if len(streams) != 1 or streams[0][1].get('source_type', 1) != 1:
        raise RuntimeError('Expected a single monitor')
    node = streams[0][0]
    result, fds = bus.call_with_unix_fd_list_sync(
        owner, ROOT, SCREENCAST, 'OpenPipeWireRemote', GLib.Variant('(oa{sv})', (session, {})),
        GLib.VariantType('(h)'), Gio.DBusCallFlags.NONE, 10000, None, None)
    fd = fds.get(result.unpack()[0])
    return f'pipewiresrc fd={fd} path={int(node)} do-timestamp=true', session, grant


def capture_pipeline(source, *, agent=False):
    # jpegenc passes I420 samples through. Match browser JPEG decoding at every
    # resolution: full range, BT.601 matrix, sRGB transfer, BT.709 primaries.
    # A rate limiter can drop the compositor's final update on a static desktop.
    rate_limit = '' if agent else ' ! videorate drop-only=true max-rate=30'
    return Gst.parse_launch(
        source + ' ! queue max-size-buffers=1 leaky=downstream' + rate_limit +
        ' ! videoconvert ! video/x-raw,format=I420,colorimetry=1:4:7:1 ! jpegenc quality=88 '
        '! appsink name=screen max-buffers=1 drop=true sync=false')


def frames(source, token):
    pipeline = capture_pipeline(source)
    sink = pipeline.get_by_name('screen')
    try:
        pipeline.set_state(Gst.State.PLAYING)
        first = True
        while True:
            sample = sink.emit('try-pull-sample', 10 * Gst.SECOND if first else Gst.SECOND)
            if sample is None:
                if first or sink.get_property('eos') or pipeline.get_bus().pop_filtered(Gst.MessageType.ERROR):
                    return
                continue
            buf = sample.get_buffer()
            if not 0 < buf.get_size() <= 16 * 1024 * 1024:
                return
            if first:
                status('ready', token=token)
                first = False
            packet(buf.extract_dup(0, buf.get_size()))
    finally:
        pipeline.set_state(Gst.State.NULL)


def active_window():
    # Query only top-level state. Never send window titles or accessibility contents.
    try:
        gi.require_version('Atspi', '2.0')
        from gi.repository import Atspi
        Atspi.set_timeout(200, 500)
        desktop = Atspi.get_desktop(0)
        active = []
        for i in range(desktop.get_child_count()):
            app = desktop.get_child_at_index(i)
            for j in range(app.get_child_count()):
                window = app.get_child_at_index(j)
                window.clear_cache()
                states = window.get_state_set()
                if states.contains(Atspi.StateType.ACTIVE) and not states.contains(Atspi.StateType.DEFUNCT):
                    if not window.app.bus_name or not window.path:
                        return None
                    active.append(window.app.bus_name + window.path)
        if len(active) == 1:
            return hashlib.sha256(active[0].encode()).hexdigest()
    except (ValueError, ImportError, GLib.Error, AttributeError, RuntimeError):
        return None


def capture_focus(previous, verify):
    # A closing native dialog can temporarily leave the compositor without focus.
    # A different identified window is never treated as a transient gap.
    current = active_window()
    if verify and previous and current is None:
        for _ in range(4):
            time.sleep(0.06)
            current = active_window()
            if current is not None:
                break
    return current


def send_input(bus, owner, session, stream, action, focus):
    def notify(method, signature, *values, options=None):
        args = GLib.Variant('(oa{sv}' + signature + ')', (session, options or {}, *values))
        bus.call_sync(owner, ROOT, REMOTE, method, args, GLib.VariantType('()'), Gio.DBusCallFlags.NONE, 1500, None)

    if not focus or active_window() != focus:
        return False
    kind = action['action']
    if kind in ('move', 'click', 'scroll'):
        notify('NotifyPointerMotionAbsolute', 'udd', stream, action['x'], action['y'])
        if kind != 'move':
            # A hot corner or focus-follows-mouse can change the target after motion.
            time.sleep(0.08)
            if active_window() != focus:
                return False
        if kind == 'click':
            notify('NotifyPointerButton', 'iu', 272, 1)
            notify('NotifyPointerButton', 'iu', 272, 0)
        elif kind == 'scroll':
            notify('NotifyPointerAxis', 'dd', 0, action['steps'] * 40)
            notify('NotifyPointerAxis', 'dd', 0, 0, options={'finish': GLib.Variant('b', True)})
    elif kind in ('text', 'key'):
        for index, (code, state) in enumerate(action['events']):
            if index and index % 16 == 0 and active_window() != focus:
                # Terminating the session releases any keys owned by its virtual device.
                raise RuntimeError('Input target changed during typing')
            notify('NotifyKeyboardKeycode', 'iu', code, state)
    else:
        raise ValueError('Unknown action')
    return True


def agent_frames(source, bus, owner, session, grant, commands, control):
    stream, props = grant['streams'][0]
    pipeline = capture_pipeline(source, agent=True)
    sink = pipeline.get_by_name('screen')
    try:
        pipeline.set_state(Gst.State.PLAYING)
        # GNOME can start the stream during the portal dialog's closing animation.
        # Keep the latest frame even when the compositor stops producing on idle.
        if sink.emit('try-pull-sample', 8 * Gst.SECOND) is None:
            return
        time.sleep(0.4)
        devices = grant.get('devices', 0) if control else 0
        status('monitor', node=stream, devices=devices,
               properties={k: props[k] for k in ('size', 'logical_size', 'position', 'source_type') if k in props})
        focus = None
        last_frame = None
        while True:
            command = commands.get()
            if command['action'] == 'capture':
                before = capture_focus(focus, command['verify']) if devices & 3 == 3 else None
                # Pull only on demand. No previously encoded frame may queue on stdout.
                sample = sink.get_property('last-sample')
                if sample is None or sink.get_property('eos') or pipeline.get_bus().pop_filtered(Gst.MessageType.ERROR):
                    return
                buf = sample.get_buffer()
                if not 0 < buf.get_size() <= 16 * 1024 * 1024:
                    return
                # The approval dialog must have caused a redraw. A frozen stream
                # must never validate its own old screenshot as a fresh target.
                if command['verify'] and (buf.pts == Gst.CLOCK_TIME_NONE or buf.pts == last_frame):
                    raise RuntimeError('Screen did not refresh after confirmation')
                last_frame = buf.pts
                focus = before if before and before == active_window() else None
                status('frame', focus=focus)
                packet(buf.extract_dup(0, buf.get_size()))
            else:
                if not focus or command['focus'] != focus or devices & 3 != 3:
                    return
                sent = send_input(bus, owner, session, stream, command, focus)
                focus = None
                status('sent' if sent else 'stale')
    finally:
        pipeline.set_state(Gst.State.NULL)


def read_commands(commands):
    try:
        while True:
            line = sys.stdin.buffer.readline(8192)
            if not line or not line.endswith(b'\n'):
                return
            commands.put_nowait(json.loads(line))
    finally:
        os._exit(0)


def watch_parent():
    # A crashed capture helper must also close an outstanding system picker.
    os.read(0, 1)
    os._exit(0)


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else '--mobile'
    agent = mode in ('--agent', '--observe')
    saved = None
    if agent:
        commands = queue.Queue(maxsize=1)
        threading.Thread(target=read_commands, args=(commands,), daemon=True).start()
    else:
        saved = json.loads(sys.stdin.buffer.readline(8192))
        threading.Thread(target=watch_parent, daemon=True).start()
    Gst.init(None)
    required = ['pipewiresrc', 'queue', 'videoconvert', 'jpegenc', 'appsink']
    if not agent:
        required.append('videorate')
    if any(not Gst.ElementFactory.find(name) for name in required):
        return
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    portal = Gio.DBusProxy.new_sync(bus, Gio.DBusProxyFlags.NONE, None, PORTAL, ROOT, SCREENCAST, None)
    version = portal.get_cached_property('version')
    if not version or version.unpack() < (1 if agent else 4):
        return
    modes = portal.get_cached_property('AvailableCursorModes')
    status('requesting')
    owner = portal.get_name_owner()
    if not owner:
        return
    portal.connect('notify::g-name-owner', lambda *_: os._exit(0) if portal.get_name_owner() != owner else None)
    bus.connect('closed', lambda *_: os._exit(0))
    source, session, grant = video_source(bus, owner, saved, modes.unpack() if modes else 0, mode)
    threading.Thread(target=GLib.MainLoop().run, daemon=True).start()
    if agent:
        agent_frames(source, bus, owner, session, grant, commands, mode == '--agent')
    else:
        frames(source, grant.get('restore_token'))


if __name__ == '__main__':
    main()
