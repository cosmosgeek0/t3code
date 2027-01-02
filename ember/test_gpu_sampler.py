import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import gpu_sampler


class GpuSamplerTest(unittest.TestCase):
    def test_utilization(self):
        read = gpu_sampler.utilization
        self.assertEqual(read(b'{"Device Utilization %"=33,"Other"=90}'), 33)
        self.assertEqual(read(b'"Device Utilization %"=0'), 0)
        self.assertIsNone(read(b'"Renderer Utilization %"=80'))
        self.assertIsNone(read(b'"Device Utilization %"=101'))

    def test_parent_exit_stops_sampling(self):
        with tempfile.TemporaryDirectory() as folder, \
                patch("gpu_sampler.os.getppid", side_effect=[42, 1]), \
                patch("gpu_sampler.time.sleep"), \
                patch("gpu_sampler.subprocess.check_output", return_value=b'"Device Utilization %"=8') as read:
            gpu_sampler.sample(42, Path(folder))
            read.assert_called_once()
            self.assertTrue((Path(folder) / "gpu.json").exists())
