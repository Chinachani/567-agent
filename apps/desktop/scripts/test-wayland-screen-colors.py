"""Run with system Python, GStreamer and Pillow. No desktop or portal connection."""
import io
import runpy
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from PIL import Image

capture = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'src/main/remote-control/wayland-screen.py'))
capture['Gst'].init(None)


class AgentScreen(unittest.TestCase):
    def test_focus_settles_only_after_confirmation_and_never_skips_a_different_window(self):
        focus = capture['capture_focus']
        for verify, states, expected in [(True, [None, 'same'], 'same'),
                                         (True, [None, 'other', 'same'], 'other'),
                                         (True, [None] * 5, None), (False, [None], None)]:
            with patch.dict(focus.__globals__, active_window=Mock(side_effect=states)), patch('time.sleep'):
                self.assertEqual(focus('same', verify), expected)

    def test_transient_monitor_grant(self):
        for mode in ('--agent', '--observe', '--mobile'):
            with self.subTest(mode=mode):
                bus = Mock()
                bus.call_with_unix_fd_list_sync.return_value = (Mock(unpack=lambda: (0,)), Mock(get=lambda _: 88))
                requests = []

                def request(_bus, _owner, method, _sig, _args, options, interface=capture['SCREENCAST']):
                    requests.append((interface, method, {k: v.unpack() for k, v in options.items()}))
                    return {'session_handle': '/test', 'streams': [(47, {'source_type': 1})]}

                select = capture['video_source']
                with patch.dict(select.__globals__, request=request):
                    source, session, _ = select(bus, 'owner', 'saved-mobile', 2, mode)
                self.assertIn('fd=88 path=47', source)
                self.assertEqual(session, '/test')
                expected = capture['REMOTE'] if mode == '--agent' else capture['SCREENCAST']
                self.assertEqual(requests[0][:2], (expected, 'CreateSession'))
                self.assertEqual(requests[-1][:2], (expected, 'Start'))
                self.assertEqual(requests[-2][:2], (capture['SCREENCAST'], 'SelectSources'))
                self.assertEqual(requests[-2][2]['types'], 1)
                if mode == '--agent':
                    self.assertEqual(requests[1], (capture['REMOTE'], 'SelectDevices', {'types': 3}))
                else:
                    self.assertEqual(len(requests), 3)
                if mode == '--mobile':
                    self.assertEqual(requests[-2][2]['restore_token'], 'saved-mobile')
                    self.assertEqual(requests[-2][2]['persist_mode'], 2)
                else:
                    for _, _, options in requests:
                        self.assertNotIn('persist_mode', options)
                        self.assertNotIn('restore_token', options)

    def test_focus_change_after_motion_blocks_button(self):
        send = capture['send_input']
        action = {'action': 'click', 'x': 64, 'y': 48}
        for focus, expected in [(['other'], []), (['first', 'other'], ['NotifyPointerMotionAbsolute']),
                                (['first', 'first'], ['NotifyPointerMotionAbsolute',
                                                      'NotifyPointerButton', 'NotifyPointerButton'])]:
            bus = Mock()
            with patch.dict(send.__globals__, active_window=Mock(side_effect=focus)), patch('time.sleep'):
                sent = send(bus, 'owner', '/test', 47, action, 'first')
            calls = bus.call_sync.call_args_list
            self.assertEqual(sent, len(expected) == 3)
            self.assertEqual([call.args[3] for call in calls], expected)
            if calls:
                self.assertEqual(calls[0].args[4].unpack(), ('/test', {}, 47, 64, 48))
            if sent:
                self.assertEqual([call.args[4].unpack()[-2:] for call in calls[1:]], [(272, 1), (272, 0)])


class ScreenText(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        try:
            cls.helper = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'src/main/screen-control/linux-text.py'))
        except (ValueError, ImportError):
            raise unittest.SkipTest('AT-SPI bindings unavailable')

    def setUp(self):
        self.window = Mock(path='/window')
        self.window.app.bus_name = ':1.20'
        self.field = Mock(path='/entry')
        self.field.app.bus_name = self.window.app.bus_name
        self.field.get_role.return_value = self.helper['Atspi'].Role.ENTRY
        self.field.get_interfaces.return_value = ['Text', 'EditableText']
        self.field.get_n_selections.return_value = 0
        self.field.get_caret_offset.return_value = 1
        self.field.get_character_count.return_value = 3
        self.request = {'focus': self.helper['identity'](self.window), 'wayland': True}
        self.process = self.helper['process']
        override = patch.dict(self.process.__globals__, active_window=lambda: self.window, focused_field=lambda _: self.field)
        override.start()
        self.addCleanup(override.stop)

    def test_confirmed_single_insert_at_caret(self):
        text = '中-🍏'
        token = self.process(self.request)
        self.field.get_caret_offset.side_effect = [1, 1, 4]
        self.field.get_character_count.side_effect = [3, 3, 6]
        self.assertEqual(self.process(dict(self.request, target=token, text=text)), 'sent')
        self.field.insert_text.assert_called_once_with(1, text, len(text.encode('utf-8')))
        self.field.get_text.assert_not_called()

    def test_never_retries_an_uncertain_delivery(self):
        token = self.process(self.request)
        self.field.insert_text.return_value = False
        self.assertEqual(self.process(dict(self.request, target=token, text='确认')), 'uncertain')
        self.field.insert_text.assert_called_once()

    def test_physical_typing_requires_a_verified_focused_text_field(self):
        self.field.get_interfaces.return_value = ['Text']
        expected = self.process(self.request)
        self.assertRegex(expected, r'^latin:[0-9a-f]{64}$')
        self.field.get_caret_offset.return_value = 2
        self.assertNotEqual(self.process(self.request), expected)
        with patch.dict(self.process.__globals__, focused_field=lambda _: None):
            self.assertEqual(self.process(self.request), 'blocked')
        with patch.dict(self.process.__globals__, active_window=lambda: None):
            self.assertEqual(self.process(self.request), 'blocked')
        self.field.insert_text.assert_not_called()

    def test_refuses_password_selection_and_changed_caret_field_or_window(self):
        token = self.process(self.request)
        command = dict(self.request, target=token, text='测试')
        self.assertEqual(self.process(dict(command, focus='other')), 'blocked')
        self.field.path = '/other'
        self.assertEqual(self.process(command), 'blocked')
        self.field.path = '/entry'
        self.field.get_caret_offset.return_value = 2
        self.assertEqual(self.process(command), 'blocked')
        self.field.get_caret_offset.return_value = 1
        self.field.get_n_selections.return_value = 1
        self.assertEqual(self.process(command), 'blocked')
        self.field.get_n_selections.return_value = 0
        self.field.get_role.return_value = self.helper['Atspi'].Role.PASSWORD_TEXT
        self.assertEqual(self.process(command), 'blocked')
        self.field.insert_text.assert_not_called()
        self.field.get_text.assert_not_called()


class ScreenColors(unittest.TestCase):
    def test_srgb_screen_survives_jpeg(self):
        for layout, width, height in [('BGRx', 1920, 1080), ('RGBx', 640, 480)]:
            with self.subTest(layout=layout):
                samples = []
                source = (f'videotestsrc num-buffers=1 pattern=smpte ! video/x-raw,format={layout},'
                          f'width={width},height={height},colorimetry=sRGB')
                frames = capture['frames']
                with patch.dict(frames.__globals__, packet=samples.append):
                    frames(source, None)
                self.assertEqual(len(samples), 2)  # ready followed by one JPEG
                with Image.open(io.BytesIO(samples[1])) as image:
                    self.assertEqual(image.size, (width, height))
                    # Top two thirds are the seven full-intensity SMPTE bars.
                    bars = [(255, 255, 255), (255, 255, 0), (0, 255, 255), (0, 255, 0),
                            (255, 0, 255), (255, 0, 0), (0, 0, 255)]
                    for x, expected in enumerate(bars):
                        pixel = image.getpixel(((2 * x + 1) * width // 14, height // 3))
                        for actual, target in zip(pixel, expected):
                            self.assertAlmostEqual(actual, target, delta=4, msg=f'{pixel} vs {expected}')


if __name__ == '__main__':
    unittest.main()
