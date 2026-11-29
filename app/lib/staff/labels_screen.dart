/// The packs a manufacturer just made, as the DataMatrix codes to print on
/// them. The serials exist nowhere else (the ledger keeps only their hashes),
/// so this screen is the only copy. For the demo, scan them off this screen
/// with a second phone.
library;

import 'package:barcode_widget/barcode_widget.dart';
import 'package:flutter/material.dart';

import 'staff_api.dart';

class LabelsScreen extends StatelessWidget {
  const LabelsScreen({super.key, required this.batchId, required this.labels, required this.txId});

  final String batchId;
  final List<PackLabel> labels;
  final String txId;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text('Batch $batchId: ${labels.length} new packs')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          GridView.count(
            crossAxisCount: 2,
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            mainAxisSpacing: 12,
            crossAxisSpacing: 12,
            childAspectRatio: 0.8,
            children: [
              for (final (i, label) in labels.indexed)
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(10),
                    child: Column(
                      children: [
                        Text('Pack ${i + 1}', style: const TextStyle(fontWeight: FontWeight.w600)),
                        const SizedBox(height: 8),
                        Expanded(
                          child: BarcodeWidget(
                            barcode: Barcode.dataMatrix(),
                            data: label.data,
                            backgroundColor: Colors.white,
                            errorBuilder: (context, error) => Center(child: Text(error)),
                          ),
                        ),
                        const SizedBox(height: 8),
                        Text(label.serial, style: const TextStyle(fontFamily: 'monospace', fontSize: 12.5)),
                      ],
                    ),
                  ),
                ),
            ],
          ),
        ],
      ),
    );
  }
}
