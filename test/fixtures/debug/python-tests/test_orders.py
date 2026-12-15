import multiprocessing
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

    def test_totals_in_a_spawned_worker(self):
        # multiprocessing's spawn runs its worker as Python given its code with -c, as uvicorn's --reload runs its server.
        with multiprocessing.get_context("spawn").Pool(1) as pool:
            self.assertEqual(pool.apply(total, ([1, 2],)), 3)


if __name__ == "__main__":
    unittest.main()
