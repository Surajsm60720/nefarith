import unittest

from spoken import say_units


class SayUnitsTest(unittest.TestCase):
    def test_english_units_after_numbers(self):
        self.assertEqual(
            say_units("memory is at 19 of 24 GB, disk has 168 GB free", "e"),
            "memory is at 19 of 24 gigabytes, disk has 168 gigabytes free",
        )
        self.assertEqual(say_units("about 2.2 GB of memory", "e"), "about 2.2 gigabytes of memory")
        self.assertEqual(say_units("1 GB left", "e"), "1 gigabyte left")
        self.assertEqual(say_units("a 512MB file at 40 MB/s", "e"), "a 512 megabytes file at 40 megabytes per second")
        self.assertEqual(say_units("ping 23 ms on 300 Mbps", "e"), "ping 23 milliseconds on 300 megabits per second")

    def test_japanese(self):
        self.assertEqual(say_units("メモリは24 GBのうち19 GB", "j"), "メモリは24ギガバイトのうち19ギガバイト")

    def test_leaves_other_text_alone(self):
        for text in ("GB is short for gigabyte.", "The GBA was fun.", "2 GBP", "15 msgs", "Watch 3 MS Office"):
            self.assertEqual(say_units(text, "e"), text)


if __name__ == "__main__":
    unittest.main()
