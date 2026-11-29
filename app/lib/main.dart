/// The home screen: consumers scan a pack and get its verdict; staff of the
/// supply chain's companies sign in to record each pack's journey on the ledger.
library;

import 'package:flutter/material.dart';

import 'api.dart';
import 'scan_screen.dart';
import 'staff/staff_home.dart';
import 'theme.dart';

void main() => runApp(const MedVerifyApp());

class MedVerifyApp extends StatelessWidget {
  const MedVerifyApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'MedVerify',
      theme: buildTheme(),
      debugShowCheckedModeBanner: false,
      // Android draws apps edge to edge, under the navigation keys. Keep every
      // screen and dialog above them; the strip behind the keys is plain background.
      builder: (context, child) => ColoredBox(
        color: const Color(0xFFF2F4F6),
        child: SafeArea(top: false, child: child!),
      ),
      home: const HomeScreen(),
    );
  }
}

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key});

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  final MedVerifyApi _api = MedVerifyApi();

  @override
  void dispose() {
    _api.close();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(24, 40, 24, 24),
          children: [
            const Text(
              'MedVerify',
              style: TextStyle(fontSize: 34, fontWeight: FontWeight.w700, letterSpacing: -0.5),
            ),
            const SizedBox(height: 8),
            const Text(
              'Check whether a pack of medicine is genuine before you take it.',
              style: TextStyle(fontSize: 16, color: Color(0xFF47555F), height: 1.4),
            ),
            const SizedBox(height: 32),
            FilledButton.icon(
              onPressed: () => Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => ScanScreen(api: _api)),
              ),
              icon: const Icon(Icons.qr_code_scanner),
              label: const Text('Scan a pack'),
              style: FilledButton.styleFrom(
                minimumSize: const Size.fromHeight(52),
                textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
              ),
            ),
            const SizedBox(height: 12),
            // Manufacturers, distributors, pharmacies and regulators record each
            // pack's journey on the ledger; a consumer's scan reads it back.
            OutlinedButton.icon(
              onPressed: () => Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => StaffLoginScreen(baseUrl: _api.baseUrl)),
              ),
              icon: const Icon(Icons.badge_outlined),
              label: const Text('Staff sign in'),
              style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(48)),
            ),
          ],
        ),
      ),
    );
  }
}
