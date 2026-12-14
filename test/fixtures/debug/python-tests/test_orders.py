import os
import subprocess
import sys
import unittest

from orders import total


class TotalTest(unittest.TestCase):
    def test_adds_the_lines(self):
        result = total([3, 4])
        self.assertEqual(result, 7)

    def test_reports_in_a_process_of_its_own(self):
        folder = os.path.dirname(os.path.abspath(__file__))
        report = subprocess.run([sys.executable, "report.py"], cwd=folder, capture_output=True, text=True, check=True)
        self.assertIn("report total 30", report.stdout)


if __name__ == "__main__":
    unittest.main()
