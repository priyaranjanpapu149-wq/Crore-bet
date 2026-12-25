import 'package:flutter_test/flutter_test.dart';
import 'package:crorebet_app/screens/referral/share_now_screen.dart';

void main() {
  test('referral links use the Crore Bet domain and keep the code', () {
    expect(cbReferralLink('CB12345678'), 'https://crorebet.com/register?ref=CB12345678');
    expect(Uri.parse(cbReferralLink('CB+12&34')).queryParameters, {'ref': 'CB+12&34'});
  });
}
