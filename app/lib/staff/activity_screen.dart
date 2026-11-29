/// What happened on the ledger, newest first: who did what, in which
/// transaction and block, and which organisations' peers endorsed it.
///
/// On Fabric a write counts only once peers of enough organisations ran the
/// chaincode and signed the same result (the endorsement policy: here, 2 of
/// the 3), so "endorsed by" shows that agreement for each transaction.
library;

import 'package:flutter/material.dart';

import '../api.dart';
import 'staff_api.dart';

class ActivityScreen extends StatefulWidget {
  const ActivityScreen({super.key, required this.api});

  final StaffApi api;

  @override
  State<ActivityScreen> createState() => _ActivityScreenState();
}

class _ActivityScreenState extends State<ActivityScreen> {
  final _entries = <ActivityEntry>[];
  String? _error;
  bool _loading = false;
  bool _more = true; // an older page may exist

  static const _pageSize = 50;

  @override
  void initState() {
    super.initState();
    _load(fresh: true);
  }

  Future<void> _load({bool fresh = false}) async {
    if (_loading) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final (_, page) = await widget.api.activity(before: fresh || _entries.isEmpty ? null : _entries.last.at, limit: _pageSize);
      if (!mounted) return;
      setState(() {
        if (fresh) _entries.clear();
        _entries.addAll(page);
        _more = page.length == _pageSize;
      });
    } on ApiException catch (err) {
      if (mounted) setState(() => _error = err.message);
    } catch (_) {
      if (mounted) setState(() => _error = 'Could not reach the server at ${widget.api.baseUrl}.');
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  static const _icons = {
    'DrugRegistered': Icons.medication_outlined,
    'BatchCreated': Icons.add_box_outlined,
    'UnitsCommissioned': Icons.qr_code_2,
    'Shipped': Icons.local_shipping_outlined,
    'Received': Icons.inventory_2_outlined,
    'Dispensed': Icons.shopping_bag_outlined,
    'Suspended': Icons.pause_circle_outline,
    'SuspensionLifted': Icons.play_circle_outline,
    'BatchRecalled': Icons.report_outlined,
  };

  static String _when(DateTime at) {
    final t = at.toLocal();
    String two(int n) => n.toString().padLeft(2, '0');
    return '${two(t.day)}/${two(t.month)}/${t.year} ${two(t.hour)}:${two(t.minute)}:${two(t.second)}';
  }

  // "Org1MSP" -> "Org1"
  static String _org(String msp) => msp.endsWith('MSP') ? msp.substring(0, msp.length - 3) : msp;

  Widget _entry(ActivityEntry e) {
    final colour = !e.valid
        ? const Color(0xFFA8372A)
        : switch (e.event) {
            'BatchRecalled' => const Color(0xFFA8372A),
            'Suspended' => const Color(0xFF8F6310),
            'Dispensed' => const Color(0xFF1F6B45),
            _ => const Color(0xFF1D3F73),
          };
    final proof = [
      'tx ${e.txId.length > 10 ? e.txId.substring(0, 10) : e.txId}…',
      if (e.block != null) 'block ${e.block}',
      if (e.endorsedBy.isNotEmpty) 'endorsed by ${e.endorsedBy.map(_org).join(', ')}',
    ].join('  ·  ');
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 12, 12, 10),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(_icons[e.event] ?? Icons.link, color: colour, size: 22),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text.rich(TextSpan(children: [
                    TextSpan(text: e.actorName ?? 'Someone', style: const TextStyle(fontWeight: FontWeight.w600)),
                    TextSpan(text: ' ${e.summary}'),
                  ])),
                  const SizedBox(height: 4),
                  Text(
                    '${_when(e.at)}${e.actorMsp == null ? '' : '  ·  ${_org(e.actorMsp!)}'}',
                    style: const TextStyle(fontSize: 12, color: Color(0xFF78858F)),
                  ),
                  Text(proof, style: const TextStyle(fontSize: 11.5, color: Color(0xFF78858F), fontFamily: 'monospace')),
                  if (!e.valid)
                    const Padding(
                      padding: EdgeInsets.only(top: 4),
                      child: Text('Rejected at validation: it changed nothing.',
                          style: TextStyle(fontSize: 12, color: Color(0xFFA8372A), fontWeight: FontWeight.w600)),
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Ledger activity'),
        actions: [IconButton(onPressed: _loading ? null : () => _load(fresh: true), icon: const Icon(Icons.refresh), tooltip: 'Refresh')],
      ),
      body: RefreshIndicator(
        onRefresh: () => _load(fresh: true),
        child: ListView(
          padding: const EdgeInsets.all(12),
          children: [
            if (_error != null)
              Card(
                color: const Color(0xFFF7E4E0),
                child: Padding(padding: const EdgeInsets.all(14), child: Text(_error!)),
              ),
            if (_entries.isEmpty && !_loading && _error == null)
              const Padding(padding: EdgeInsets.all(24), child: Center(child: Text('Nothing on the ledger yet.'))),
            for (final e in _entries) _entry(e),
            if (_loading)
              const Padding(padding: EdgeInsets.all(16), child: Center(child: CircularProgressIndicator()))
            else if (_more && _entries.isNotEmpty)
              TextButton(onPressed: () => _load(), child: const Text('Older')),
          ],
        ),
      ),
    );
  }
}
