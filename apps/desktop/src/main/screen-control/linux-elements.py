"""Return a bounded, non-sensitive accessibility snapshot of the active window."""
import hashlib
import json
import os
import sys
import time

import gi

gi.require_version('Atspi', '2.0')
from gi.repository import Atspi


def identity(node):
    if not node.app.bus_name or not node.path:
        raise ValueError('Missing accessible identity')
    return hashlib.sha256((node.app.bus_name + node.path).encode()).hexdigest()


def active_window():
    active = []
    for app in Atspi.get_desktop(0):
        for window in app:
            window.clear_cache()
            states = window.get_state_set()
            if states.contains(Atspi.StateType.ACTIVE) and not states.contains(Atspi.StateType.DEFUNCT):
                active.append(window)
    return active[0] if len(active) == 1 else None


def is_sensitive(node):
    role = str(node.get_role()).lower()
    return 'password' in role or 'secure' in role


def role_name(node):
    try:
        return node.get_role_name() or 'unknown'
    except Exception:
        return 'unknown'


def elements(window, request):
    if window is None:
        return []
    window_id = identity(window)
    if request.get('wayland'):
        if request.get('focus') != window_id:
            return []
    else:
        try:
            import gi as _gi
            _gi.require_version('Gdk', '3.0')
            _gi.require_version('Wnck', '3.0')
            from gi.repository import Gdk, Wnck
            if not Gdk.Display.get_default():
                return []
            screen = Wnck.Screen.get_default()
            screen.force_update()
            native = screen.get_active_window()
            if not native or native.get_pid() != window.get_process_id():
                return []
            window_id += '/' + str(native.get_xid())
            if request.get('focus') != window_id:
                return []
        except Exception:
            return []

    result = []
    pending = [(window, 0)]
    remaining = 256
    deadline = time.monotonic() + 0.6
    while pending and remaining > 0 and time.monotonic() < deadline and len(result) < 160:
        node, depth = pending.pop()
        remaining -= 1
        try:
            node.clear_cache()
            state = node.get_state_set()
            if state.contains(Atspi.StateType.DEFUNCT):
                continue
            if is_sensitive(node):
                continue
            visible = state.contains(Atspi.StateType.SHOWING) and state.contains(Atspi.StateType.VISIBLE)
            name = (node.get_name() or '').strip()
            description = (node.get_description() or '').strip()
            if visible and (name or description):
                extents = node.get_extents(Atspi.CoordType.SCREEN)
                if extents.width > 0 and extents.height > 0:
                    result.append({
                        'role': role_name(node),
                        'name': name,
                        **({'description': description} if description else {}),
                        'x': extents.x,
                        'y': extents.y,
                        'width': extents.width,
                        'height': extents.height,
                    })
            count = node.get_child_count()
            if count < 0 or count > remaining - len(pending):
                continue
            pending.extend((node.get_child_at_index(i), depth + 1) for i in range(count))
        except Exception:
            continue
    return result


def process(request):
    # AT-SPI may abort the interpreter when no graphical session or accessibility
    # bus is available. Return an empty result before connecting in headless mode.
    if not os.environ.get('DISPLAY') and not os.environ.get('WAYLAND_DISPLAY'):
        return []
    if not os.environ.get('DBUS_SESSION_BUS_ADDRESS') and not os.environ.get('AT_SPI_BUS_ADDRESS'):
        return []
    Atspi.set_timeout(150, 300)
    try:
        return elements(active_window(), request)
    except Exception:
        return []


if __name__ == '__main__':
    print(json.dumps(process(json.loads(sys.stdin.buffer.readline(4096))), ensure_ascii=False))
