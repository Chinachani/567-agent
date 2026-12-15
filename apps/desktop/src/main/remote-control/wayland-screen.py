"""Read a single user-approved ScreenCast stream. All I/O is on inherited pipes."""
import json
import os
import secrets
import struct
import sys
import threading

import gi

gi.require_version('Gst', '1.0')
from gi.repository import Gio, GLib, Gst

PORTAL = 'org.freedesktop.portal.Desktop'
ROOT = '/org/freedesktop/portal/desktop'
SCREENCAST = 'org.freedesktop.portal.ScreenCast'


def packet(data):
    sys.stdout.buffer.write(struct.pack('>I', len(data)))
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def status(result, **fields):
    packet(json.dumps(dict(result=result, **fields)).encode())


def request(bus, owner, method, signature, args, options):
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
        result = bus.call_sync(owner, ROOT, SCREENCAST, method, GLib.Variant(signature, (*args, options)),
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


def video_source(bus, owner, saved, cursor_modes):
    session = request(bus, owner, 'CreateSession', '(a{sv})', (), {
        'session_handle_token': GLib.Variant('s', 'agent567_' + secrets.token_hex(16)),
    })['session_handle']
    # The portal can revoke a session while the desktop is static or the output pipe is blocked.
    bus.signal_subscribe(owner, 'org.freedesktop.portal.Session', 'Closed', session,
                         None, Gio.DBusSignalFlags.NONE, lambda *_: os._exit(0))
    options = {'types': GLib.Variant('u', 1), 'multiple': GLib.Variant('b', False),
               'persist_mode': GLib.Variant('u', 2)}
    if cursor_modes & 2:
        options['cursor_mode'] = GLib.Variant('u', 2)
    if saved:
        options['restore_token'] = GLib.Variant('s', saved)
    request(bus, owner, 'SelectSources', '(oa{sv})', (session,), options)
    grant = request(bus, owner, 'Start', '(osa{sv})', (session, ''), {})
    streams = grant['streams']
    if len(streams) != 1 or streams[0][1].get('source_type', 1) != 1:
        raise RuntimeError('Expected a single monitor')
    node = streams[0][0]
    result, fds = bus.call_with_unix_fd_list_sync(
        owner, ROOT, SCREENCAST, 'OpenPipeWireRemote', GLib.Variant('(oa{sv})', (session, {})),
        GLib.VariantType('(h)'), Gio.DBusCallFlags.NONE, 10000, None, None)
    fd = fds.get(result.unpack()[0])
    return f'pipewiresrc fd={fd} path={int(node)} do-timestamp=true', grant.get('restore_token')


def frames(source, token):
    # jpegenc passes I420 samples through. Match browser JPEG decoding at every
    # resolution: full range, BT.601 matrix, sRGB transfer, BT.709 primaries.
    pipeline = Gst.parse_launch(
        source + ' ! queue max-size-buffers=1 leaky=downstream ! videorate drop-only=true max-rate=30 '
        '! videoconvert ! video/x-raw,format=I420,colorimetry=1:4:7:1 ! jpegenc quality=88 '
        '! appsink name=screen max-buffers=1 drop=true sync=false')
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


def watch_parent():
    # A crashed capture helper must also close an outstanding system picker.
    os.read(0, 1)
    os._exit(0)


def main():
    saved = json.loads(sys.stdin.buffer.readline(8192))
    threading.Thread(target=watch_parent, daemon=True).start()
    Gst.init(None)
    if any(not Gst.ElementFactory.find(name) for name in
           ('pipewiresrc', 'queue', 'videorate', 'videoconvert', 'jpegenc', 'appsink')):
        return
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    portal = Gio.DBusProxy.new_sync(bus, Gio.DBusProxyFlags.NONE, None, PORTAL, ROOT, SCREENCAST, None)
    version = portal.get_cached_property('version')
    if not version or version.unpack() < 4:
        return
    modes = portal.get_cached_property('AvailableCursorModes')
    status('requesting')
    owner = portal.get_name_owner()
    if not owner:
        return
    portal.connect('notify::g-name-owner', lambda *_: os._exit(0) if portal.get_name_owner() != owner else None)
    bus.connect('closed', lambda *_: os._exit(0))
    source, token = video_source(bus, owner, saved, modes.unpack() if modes else 0)
    threading.Thread(target=GLib.MainLoop().run, daemon=True).start()
    frames(source, token)


if __name__ == '__main__':
    main()
