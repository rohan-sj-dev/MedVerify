/// Scans pack codes for staff. Shipping and receiving scan many packs, then
/// send them in one ledger transaction; selling and looking up take one.
/// It returns the codes read, as a list, or null if the person backs out.
library;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

class PackScanner extends StatefulWidget {
  const PackScanner({super.key, required this.title, this.many = true});

  final String title;

  /// Many: keep scanning until Done. One: return the first code read.
  final bool many;

  @override
  State<PackScanner> createState() => _PackScannerState();
}

class _PackScannerState extends State<PackScanner> {
  // Serialised packs carry a DataMatrix (GS1) or a QR code; a plain barcode names no pack.
  final _controller = MobileScannerController(formats: const [BarcodeFormat.dataMatrix, BarcodeFormat.qrCode]);
  final _codes = <String>[]; // in the order scanned, each once
  bool _done = false; // one code: taken, the screen is closing

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _onDetect(BarcodeCapture capture) {
    final read = capture.barcodes.map((b) => b.rawValue).whereType<String>().where((c) => c.isNotEmpty).toSet();
    // One code: only a single code inside the square, so a sheet of labels never gives the wrong pack.
    if (!widget.many) {
      if (_done || read.length != 1) return;
      _done = true;
      HapticFeedback.mediumImpact();
      Navigator.of(context).pop([read.single]);
      return;
    }
    for (final code in read) {
      if (_codes.contains(code)) continue;
      HapticFeedback.mediumImpact();
      setState(() => _codes.add(code));
    }
  }

  // One code: the camera, with only the square in the middle read.
  Widget _single() => LayoutBuilder(
    builder: (context, constraints) {
      final size = constraints.biggest;
      final side = size.shortestSide * 0.6;
      final window = Rect.fromCenter(center: size.center(Offset.zero), width: side, height: side);
      return Stack(
        fit: StackFit.expand,
        children: [
          MobileScanner(controller: _controller, scanWindow: window, onDetect: _onDetect),
          ScanWindowOverlay(
            controller: _controller,
            scanWindow: window,
            borderColor: Colors.white,
            borderWidth: 3,
            borderRadius: BorderRadius.circular(12),
          ),
        ],
      );
    },
  );

  // "(21)7KQ2…" -> the serial, enough for a person to tell packs apart.
  static String _short(String code) {
    final serial = RegExp(r'21([A-Z0-9]{6,20})$').firstMatch(code)?.group(1);
    return serial ?? (code.length > 24 ? '${code.substring(0, 24)}…' : code);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.title),
        actions: [IconButton(onPressed: () => _controller.toggleTorch(), icon: const Icon(Icons.flashlight_on_outlined), tooltip: 'Torch')],
      ),
      body: !widget.many
          ? _single()
          : Column(
              children: [
                Expanded(
                  flex: 3,
                  child: MobileScanner(controller: _controller, onDetect: _onDetect),
                ),
                Expanded(
                  flex: 2,
                  child: Column(
                    children: [
                      Padding(
                        padding: const EdgeInsets.fromLTRB(16, 12, 8, 4),
                        child: Row(
                          children: [
                            Text(
                              '${_codes.length} pack${_codes.length == 1 ? '' : 's'} scanned',
                              style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600),
                            ),
                            const Spacer(),
                            if (_codes.isNotEmpty) TextButton(onPressed: () => setState(_codes.clear), child: const Text('Clear')),
                          ],
                        ),
                      ),
                      Expanded(
                        child: _codes.isEmpty
                            ? const Center(
                                child: Text('Point the camera at each pack’s code.', style: TextStyle(color: Color(0xFF78858F))),
                              )
                            : ListView(
                                children: [
                                  for (final code in _codes.reversed)
                                    ListTile(
                                      dense: true,
                                      leading: const Icon(Icons.medication_outlined, size: 20),
                                      title: Text(_short(code), style: const TextStyle(fontFamily: 'monospace')),
                                      trailing: IconButton(
                                        icon: const Icon(Icons.close, size: 18),
                                        onPressed: () => setState(() => _codes.remove(code)),
                                      ),
                                    ),
                                ],
                              ),
                      ),
                      Padding(
                        padding: const EdgeInsets.fromLTRB(16, 4, 16, 16),
                        child: FilledButton(
                          onPressed: _codes.isEmpty ? null : () => Navigator.of(context).pop(List<String>.of(_codes)),
                          style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(48)),
                          child: Text(_codes.isEmpty ? 'Done' : 'Done: ${_codes.length} pack${_codes.length == 1 ? '' : 's'}'),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
    );
  }
}
