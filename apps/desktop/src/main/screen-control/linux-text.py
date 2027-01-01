"""Inspect one focused field or insert one approved string. Never read its contents."""
import hashlib
import json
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


def x11_window():
    gi.require_version('Gdk', '3.0')
    gi.require_version('Wnck', '3.0')
    from gi.repository import Gdk, Wnck
    if not Gdk.Display.get_default():
        return None
    screen = Wnck.Screen.get_default()
    screen.force_update()
    return screen.get_active_window()


def focused_field(window):
    # Bound the walk even for a browser with a large accessibility tree.
    remaining = 256
    deadline = time.monotonic() + 0.45
    pending = [window]
    field = None
    while pending:
        node = pending.pop()
        remaining -= 1
        if remaining < 0 or time.monotonic() > deadline:
            return None
        node.clear_cache()
        state = node.get_state_set()
        if state.contains(Atspi.StateType.DEFUNCT):
            continue
        if node.get_role() == Atspi.Role.PASSWORD_TEXT:
            continue
        if state.contains(Atspi.StateType.FOCUSED):
            if field is not None:
                return None
            field = node
        count = node.get_child_count()
        if count < 0 or count > remaining - len(pending):
            return None
        pending.extend(node.get_child_at_index(i) for i in range(count))
    return field


def inspect_field(field):
    field.clear_cache()
    role = field.get_role()
    states = field.get_state_set()
    required = ('FOCUSED', 'SHOWING', 'VISIBLE', 'EDITABLE', 'SENSITIVE', 'ENABLED')
    if role not in (Atspi.Role.TEXT, Atspi.Role.ENTRY):
        return 'blocked'
    if not all(states.contains(getattr(Atspi.StateType, name)) for name in required):
        return 'blocked'
    label = f'{field.get_name()} {field.get_description()}'
    if re.search(r'password|passcode|passphrase|secret|token|api[ _-]?key|one[ _-]?time|\b(otp|pin|cvv|cvc)\b|card[ _-]?number|密码|口令|验证码|密钥|银行卡|安全码', label, re.I):
        return 'blocked'
    if 'Text' not in field.get_interfaces() or field.get_n_selections() != 0:
        return 'blocked'
    caret = field.get_caret_offset()
    length = field.get_character_count()
    if not 0 <= caret <= length:
        return 'blocked'
    return caret, length


def process(request):
    Atspi.set_timeout(150, 300)
    window = active_window()
    if window is None:
        return 'blocked'
    window_id = identity(window)
    if request.get('wayland'):
        if request['focus'] != window_id:
            return 'blocked'
    else:
        native = x11_window()
        if not native or not native.get_pid() or native.get_pid() != window.get_process_id():
            return 'blocked'
        if request['focus'] != str(native.get_xid()):
            return 'blocked'
        window_id += '/' + request['focus']
    field = focused_field(window)
    if field is None:
        return 'blocked'
    metrics = inspect_field(field)
    if isinstance(metrics, str):
        return metrics
    caret, length = metrics
    editable = 'EditableText' in field.get_interfaces()
    # Undo only the expected caret and length advance when checking physical typing.
    inserted = request.get('inserted', 0)
    if not 0 <= inserted <= caret:
        return 'blocked'
    marker = f'{window_id}/{identity(field)}/{caret - inserted}/{length - inserted}'
    token = hashlib.sha256(marker.encode()).hexdigest()
    if not editable:
        return 'blocked' if 'text' in request else 'latin:' + token
    if 'text' not in request:
        return token
    window.clear_cache()
    if token != request['target'] or not window.get_state_set().contains(Atspi.StateType.ACTIVE):
        return 'blocked'
    text = request['text']
    if not text or len(text) > 120 or not text.isprintable() or inspect_field(field) != metrics:
        return 'blocked'
    # AT-SPI takes a UTF-8 byte count but reports caret offsets in characters.
    if field.insert_text(caret, text, len(text.encode('utf-8'))):
        if inspect_field(field) == (caret + len(text), length + len(text)):
            return 'sent'
    return 'uncertain'


if __name__ == '__main__':
    print(process(json.loads(sys.stdin.buffer.readline(4096))))
