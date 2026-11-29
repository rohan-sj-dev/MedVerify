import 'package:flutter_test/flutter_test.dart';
import 'package:medverify_app/staff/staff_actions.dart';

void main() {
  group('a GTIN typed by a manufacturer', () {
    test('accepts a GTIN, and a barcode number off a real box', () {
      expect(gtinProblem('08901234567906'), isNull);
      expect(gtinProblem('8901148273306'), isNull); // Dr. Reddy's box, EAN-13
      expect(gtinProblem('8906019647460'), isNull); // Digene strip, EAN-13
    });

    test('names the check digit a mistyped number should end in', () {
      expect(gtinProblem('08901234567893'), contains('it must be 0'));
    });

    test('refuses a number of the wrong length', () {
      expect(gtinProblem('890114827330'), isNull); // 12 digits (UPC-A) is fine
      expect(gtinProblem('89011482733'), contains('14 digits'));
    });

    test('sends a barcode number to the ledger as 14 digits', () {
      expect(asGtin14('8901148273306'), '08901148273306');
      expect(asGtin14('08901234567906'), '08901234567906');
    });
  });
}
