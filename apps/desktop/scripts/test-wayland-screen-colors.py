"""Run with system Python, GStreamer and Pillow. No desktop or portal connection."""
import io
import runpy
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

capture = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'src/main/remote-control/wayland-screen.py'))
capture['Gst'].init(None)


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
