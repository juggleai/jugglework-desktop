import unittest
from unittest.mock import Mock, patch

import worker


class Dispatch(unittest.TestCase):
    def setUp(self):
        self.design = Mock()
        self.base = Mock()
        self.sample = dict(text='清晨好。', language='Chinese')

    @patch('worker.encode')
    def test_description_is_not_spoken(self, encode):
        self.design.generate_voice_design.return_value = (['generated'], 24000)
        data = dict(self.sample, instruct='沉稳的成年旁白')
        worker.execute(self.design, self.base, dict(data, op='design'))
        self.design.generate_voice_design.assert_called_once_with(**data)
        encode.assert_called_once_with(['generated'], 24000)
        self.assertFalse(self.base.mock_calls)

    @patch('worker.encode')
    @patch('worker.prompt')
    def test_old_text_is_reference_only(self, prompt, encode):
        self.base.generate_voice_clone.return_value = (['new'], 24000)
        data = dict(self.sample, op='speech', audio='test-reference', input='新的台词。', speed=0.85)
        worker.execute(self.design, self.base, data)
        prompt.assert_called_once_with(self.base, data)
        self.base.generate_voice_clone.assert_called_once_with(text='新的台词。', language='Chinese',
                                                              voice_clone_prompt=prompt.return_value)
        encode.assert_called_once_with(['new'], 24000, speed=0.85)
        self.assertFalse(self.design.mock_calls)

    @patch('worker.prompt', side_effect=ValueError('invalid'))
    def test_invalid_prompt_rejected(self, prompt):
        with self.assertRaises(ValueError):
            worker.execute(self.design, self.base, dict(self.sample, op='check'))
        self.assertFalse(self.base.generate_voice_clone.called)


if __name__ == '__main__':
    unittest.main()
