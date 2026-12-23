import unittest
from tools.official import printed_values

class PrintedContactsTests(unittest.TestCase):
    def test_vertical_phone_without_separator(self):
        self.assertEqual(printed_values('株式会社見本\n電話（〇九九）一二三│四五六七番')['phone'],
                         '（〇九九）一二三│四五六七')
        self.assertEqual(printed_values('ＴＥＬ：099.123.4567')['phone'], '099.123.4567')

    def test_multiple_phone_values_require_review(self):
        self.assertNotIn('phone', printed_values('本社 電話（〇九九）一二三│四五六七番\n営業所 電話 099-123-4568'))
        self.assertEqual(printed_values('電話 099-123-4567\nFAX 099-123-4568')['phone'], '099-123-4567')
        self.assertNotIn('phone', printed_values('FAX 099-123-4568'))
        self.assertNotIn('phone', printed_values('電話 099-123-45678-9'))
        self.assertNotIn('phone', printed_values('電話相談'))
        self.assertNotIn('phone', printed_values('電話 099-123-4567O'))
        self.assertNotIn('phone', printed_values('HOTEL 099-123-4567'))

    def test_unlabelled_address_is_extracted_without_guessing_venue(self):
        self.assertEqual(printed_values('株式会社見本\n〒123-4567 見本市中央二丁目五番二三号 見本ビル5F')['address'],
                         '見本市中央二丁目五番二三号 見本ビル5F')
        self.assertNotIn('address', printed_values('会場\n見本市中央1-1\n見本市で12月1日開催'))
        self.assertNotIn('address', printed_values('見本市中央1-1\n見本市北町2-5-23'))
        self.assertNotIn('address', printed_values('本社 見本市中央1-1\n北町営業所 見本市北町2-5-23'))
