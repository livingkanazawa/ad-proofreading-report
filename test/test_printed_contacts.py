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

    def test_unlabelled_and_qualified_phone_candidates(self):
        from tools.official import printed_phones
        self.assertEqual(printed_values('見本会社\n（〇七六）一二三│四五六八')['phone'],
                         '（〇七六）一二三│四五六八')
        self.assertEqual(printed_values('電話番号（代表）：０７６－１２３－４５６７')['phone'],
                         '０７６－１２３－４５６７')
        self.assertEqual(printed_phones('電話（代表）: 076-123-4567\n076-123-4568\nFAX\n076-123-4569'),
                         {'0761234567':'076-123-4567', '0761234568':'076-123-4568'})
        self.assertEqual(printed_phones('FAX\n076-123-4569\n〒123-4567\n2026-12-23\n0123456789'), {})

    def test_multiline_building_address(self):
        from tools.official import printed_addresses
        hq = '見本市緑町15番32号\n見本ガーデン303号'
        branch = '見本市北町2-5-23\n見本ビル\n二F'
        self.assertEqual(printed_values('住所：' + hq)['address'], hq)
        self.assertEqual(printed_addresses('本社' + hq + '\n北町営業所' + branch), {hq, branch})
        self.assertNotIn('address', printed_values('本社' + hq + '\n北町営業所' + branch))
        self.assertEqual(printed_addresses('見本市緑町1-2\n見本市北町123号'), {'見本市緑町1-2', '見本市北町123号'})
        self.assertEqual(printed_addresses('見本市緑町1-2\n会場\n見本市北町123号'), {'見本市緑町1-2'})

    def test_free_dial_and_web_labels(self):
        from tools.official import printed_phones, printed_websites
        self.assertEqual(printed_phones('TEL.099-123-4567\nﾌﾘｰﾀﾞｲﾔﾙ0120-123-456'),
                         {'0991234567':'099-123-4567','0120123456':'0120-123-456'})
        self.assertEqual(printed_phones('フリーダイヤル0120-123-456'),{'0120123456':'0120-123-456'})
        self.assertEqual(printed_websites('WEB https://sample.invalid/'),{'https://sample.invalid/'})
