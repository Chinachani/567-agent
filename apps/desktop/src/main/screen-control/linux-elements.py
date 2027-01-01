"""Return a bounded, non-sensitive accessibility snapshot of the active window."""
import hashlib
import json
import os
import re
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


def window_focus(window, wayland):
    if window is None:
        return None
    if wayland:
        return identity(window)
    gi.require_version('Gdk', '3.0')
    gi.require_version('Wnck', '3.0')
    from gi.repository import Gdk, Wnck
    if not Gdk.Display.get_default():
        return None
    screen = Wnck.Screen.get_default()
    screen.force_update()
    native = screen.get_active_window()
    if not native or not native.get_pid() or native.get_pid() != window.get_process_id():
        return None
    return str(native.get_xid())


def elements(window, request):
    focus = window_focus(window, request.get('wayland'))
    if request.get('operation') == 'focus':
        return focus
    if not focus or request.get('focus') != focus:
        return None
    complete = True
    result = []
    pending = [window]
    remaining = 256
    deadline = time.monotonic() + 0.6
    while pending and remaining > 0 and time.monotonic() < deadline and len(result) < 160:
        node = pending.pop()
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
            if re.search(r'password|passcode|passphrase|secret|token|api[ _-]?key|one[ _-]?time|\b(otp|pin|cvv|cvc)\b|card[ _-]?number|密码|口令|验证码|密钥|银行卡|安全码', name + ' ' + description, re.I):
                continue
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
                complete = False
                continue
            pending.extend(node.get_child_at_index(i) for i in range(count))
        except Exception:
            complete = False
    current = active_window()
    if window_focus(current, request.get('wayland')) != focus or identity(current) != identity(window):
        return None
    return {'elements': result, 'complete': complete and not pending}


def process(request):
    # AT-SPI may abort the interpreter when no graphical session or accessibility
    # bus is available. Report unavailability before connecting in headless mode.
    if not os.environ.get('DISPLAY') and not os.environ.get('WAYLAND_DISPLAY'):
        return None
    if not os.environ.get('DBUS_SESSION_BUS_ADDRESS') and not os.environ.get('AT_SPI_BUS_ADDRESS'):
        return None
    Atspi.set_timeout(150, 300)
    try:
        return elements(active_window(), request)
    except Exception:
        return None


if __name__ == '__main__':
    print(json.dumps(process(json.loads(sys.stdin.buffer.readline(4096))), ensure_ascii=False))
