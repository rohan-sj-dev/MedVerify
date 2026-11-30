/// What staff do on the ledger, one method per action on the staff home
/// screen. Each write shows a spinner, then either the ledger transaction
/// that recorded it or the reason it was refused (often the chaincode's own).
library;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../api.dart';
import 'labels_screen.dart';
import 'pack_scanner.dart';
import 'staff_api.dart';

class StaffActions {
  StaffActions(this.api);

  final StaffApi api;

  // ------------------------------------------------------------- helpers

  /// Run one ledger write, then say what happened. Returns its result, or null on failure.
  Future<T?> _write<T>(BuildContext context, Future<T> Function() call, String Function(T) done) async {
    showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (_) => const AlertDialog(
        content: Row(children: [CircularProgressIndicator(), SizedBox(width: 20), Expanded(child: Text('Recording on the ledger…'))]),
      ),
    );
    T? result;
    String message;
    bool ok;
    try {
      result = await call();
      message = done(result as T);
      ok = true;
    } on ApiException catch (err) {
      message = err.message;
      ok = false;
    } catch (_) {
      message = 'Could not reach the server at ${api.baseUrl}.';
      ok = false;
    }
    if (!context.mounted) return null;
    Navigator.of(context).pop(); // the spinner
    await showDialog<void>(
      context: context,
      builder: (context) => AlertDialog(
        icon: Icon(ok ? Icons.check_circle_outline : Icons.error_outline, color: ok ? const Color(0xFF1F6B45) : const Color(0xFFA8372A)),
        title: Text(ok ? 'Done' : 'Not recorded'),
        content: Text(message),
        actions: [TextButton(onPressed: () => Navigator.of(context).pop(), child: const Text('OK'))],
      ),
    );
    return ok ? result : null;
  }

  static String _tx(String txId) => 'Ledger transaction ${txId.length > 12 ? '${txId.substring(0, 12)}…' : txId}';

  Future<List<String>?> _scan(BuildContext context, String title, {bool many = true}) =>
      Navigator.of(context).push<List<String>>(MaterialPageRoute(builder: (_) => PackScanner(title: title, many: many)));

  /// A small form: fields in, values out (or null if cancelled).
  Future<Map<String, String>?> _form(BuildContext context, String title, List<_Field> fields, {String submit = 'Save'}) {
    return Navigator.of(context).push<Map<String, String>>(
      MaterialPageRoute(builder: (_) => _FormScreen(title: title, fields: fields, submit: submit)),
    );
  }

  // -------------------------------------------------------- manufacturer

  Future<void> registerDrug(BuildContext context) async {
    final v = await _form(context, 'Register a drug', [
      _Field('gtin', 'GTIN or barcode number', hint: '08901234567906', gtin: true),
      _Field('brand', 'Brand name', hint: 'Dolo 650'),
      _Field('salt', 'Active ingredient', hint: 'Paracetamol'),
      _Field('strength', 'Strength', hint: '650 mg'),
      _Field('form', 'Dosage form', hint: 'Tablet'),
    ]);
    if (v == null || !context.mounted) return;
    await _write(
      context,
      () => api.registerDrug(gtin: v['gtin']!, brandName: v['brand']!, salt: v['salt']!, strength: v['strength']!, dosageForm: v['form']!),
      (tx) => '${v['brand']} is registered.\n\n${_tx(tx)}',
    );
  }

  Future<void> createBatch(BuildContext context) async {
    final v = await _form(context, 'Create a batch', [
      _Field('batch', 'Batch number', hint: 'D1'),
      _Field('gtin', 'GTIN or barcode number of the drug', hint: '08901234567906', gtin: true),
      _Field('mfg', 'Manufactured on', date: true),
      _Field('exp', 'Expires on', date: true),
    ]);
    if (v == null || !context.mounted) return;
    await _write(
      context,
      () => api.createBatch(batchId: v['batch']!, gtin: v['gtin']!, mfgDate: v['mfg']!, expiryDate: v['exp']!),
      (tx) => 'Batch ${v['batch']} is created.\n\n${_tx(tx)}',
    );
  }

  Future<void> makePacks(BuildContext context) async {
    final v = await _form(context, 'Make packs', [
      _Field('batch', 'Batch number', hint: 'D1'),
      _Field('count', 'How many packs (1–500)', hint: '5', digits: 0),
    ], submit: 'Make packs');
    if (v == null || !context.mounted) return;
    final made = await _write(
      context,
      () => api.makePacks(v['batch']!, int.parse(v['count']!)),
      (r) => '${r.$2.length} packs made.\n\n${_tx(r.$1)}',
    );
    if (made == null || !context.mounted) return;
    await Navigator.of(context).push(MaterialPageRoute(builder: (_) => LabelsScreen(batchId: v['batch']!, labels: made.$2, txId: made.$1)));
  }

  /// Manufacturer or distributor: choose who receives, then scan the packs.
  Future<void> ship(BuildContext context) async {
    List<Business> receivers;
    try {
      receivers = (await api.businesses()).where((b) => b.role == 'distributor' || b.role == 'pharmacy').toList()
        ..removeWhere((b) => b.id == api.user?.business);
    } on Exception catch (err) {
      if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$err')));
      return;
    }
    if (!context.mounted) return;
    final to = await showDialog<Business>(
      context: context,
      builder: (context) => SimpleDialog(
        title: const Text('Ship to'),
        children: [
          for (final b in receivers)
            SimpleDialogOption(
              onPressed: () => Navigator.of(context).pop(b),
              child: ListTile(title: Text(b.name), subtitle: Text('${b.role} · ${b.id}')),
            ),
        ],
      ),
    );
    if (to == null || !context.mounted) return;
    final codes = await _scan(context, 'Scan packs for ${to.name}');
    if (codes == null || !context.mounted) return;
    await _write(context, () => api.ship(to.id, codes),
        (tx) => '${codes.length} pack${codes.length == 1 ? '' : 's'} shipped to ${to.name}.\n\n${_tx(tx)}');
  }

  /// A manufacturer recalls its own batches; a regulator, any batch.
  Future<void> recall(BuildContext context) async {
    final regulator = api.user?.role == 'regulator';
    final v = await _form(context, 'Recall a batch', [
      _Field('batch', regulator ? 'Batch number (any manufacturer)' : 'Batch number (one you made)', hint: 'D1'),
      _Field('reason', 'Reason', hint: 'Failed dissolution test'),
    ], submit: 'Recall');
    if (v == null || !context.mounted) return;
    final sure = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text('Recall batch ${v['batch']}?'),
        content: const Text('Every pack of it will scan as recalled. Only the regulator can lift a recall.'),
        actions: [
          TextButton(onPressed: () => Navigator.of(context).pop(false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.of(context).pop(true), child: const Text('Recall')),
        ],
      ),
    );
    if (sure != true || !context.mounted) return;
    await _write(context, () => api.recall(v['batch']!, v['reason']!), (tx) => 'Batch ${v['batch']} is recalled.\n\n${_tx(tx)}');
  }

  /// Regulator only: puts a recalled batch back on sale, with the reason on the ledger.
  Future<void> liftRecall(BuildContext context) async {
    final v = await _form(context, 'Lift a recall', [
      _Field('batch', 'Batch number', hint: 'D1'),
      _Field('reason', 'Reason', hint: 'Retest passed'),
    ], submit: 'Lift recall');
    if (v == null || !context.mounted) return;
    final sure = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text('Lift the recall of batch ${v['batch']}?'),
        content: const Text('Its packs will scan as they did before the recall, and can be sold again.'),
        actions: [
          TextButton(onPressed: () => Navigator.of(context).pop(false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.of(context).pop(true), child: const Text('Lift recall')),
        ],
      ),
    );
    if (sure != true || !context.mounted) return;
    await _write(context, () => api.liftRecall(v['batch']!, v['reason']!),
        (tx) => 'The recall of batch ${v['batch']} is lifted.\n\n${_tx(tx)}');
  }

  // ---------------------------------------------- distributor, pharmacy

  Future<void> receive(BuildContext context) async {
    final codes = await _scan(context, 'Scan packs you received');
    if (codes == null || !context.mounted) return;
    await _write(context, () => api.receive(codes),
        (tx) => '${codes.length} pack${codes.length == 1 ? '' : 's'} received.\n\n${_tx(tx)}');
  }

  Future<void> sell(BuildContext context) async {
    final codes = await _scan(context, 'Scan the pack you are selling', many: false);
    if (codes == null || !context.mounted) return;
    await _write(context, () => api.sell(codes.single), (tx) => 'Sold.\n\n${_tx(tx)}');
  }

  Future<void> lookUp(BuildContext context) async {
    final codes = await _scan(context, 'Scan a pack', many: false);
    if (codes == null || !context.mounted) return;
    try {
      final (now, history) = await api.lookUp(codes.single);
      if (!context.mounted) return;
      await Navigator.of(context).push(MaterialPageRoute(builder: (_) => _PackHistoryScreen(now: now, history: history)));
    } on ApiException catch (err) {
      if (context.mounted) {
        await showDialog<void>(
          context: context,
          builder: (context) => AlertDialog(
            title: Text(err.statusCode == 404 ? 'Not on the ledger' : 'Could not look it up'),
            content: Text(err.statusCode == 404 ? 'No manufacturer has registered this pack. Its code may be fake.' : err.message),
            actions: [TextButton(onPressed: () => Navigator.of(context).pop(), child: const Text('OK'))],
          ),
        );
      }
    }
  }

  // ----------------------------------------------------------- regulator

  Future<void> suspensions(BuildContext context) =>
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => _SuspensionsScreen(actions: this)));
}

// ------------------------------------------------------------------ forms

class _Field {
  const _Field(this.key, this.label, {this.hint, this.digits, this.date = false, this.gtin = false});

  final String key;
  final String label;
  final String? hint;
  final int? digits; // digits only; and exactly this many, unless 0
  final bool date; // picked from a calendar, sent as YYYY-MM-DD
  final bool gtin; // a GTIN, or the 8-13 digit barcode number on a box; sent as 14 digits
}

/// The GS1 check digit for the digits before it: from the right, weights 3, 1, 3, …
int gs1CheckDigit(String digits) {
  var sum = 0;
  for (var i = 0; i < digits.length; i++) {
    final weight = (digits.length - i).isOdd ? 3 : 1;
    sum += int.parse(digits[i]) * weight;
  }
  return (10 - sum % 10) % 10;
}

/// A barcode number as the ledger keeps it: 14 digits, zeros in front.
String asGtin14(String digits) => digits.padLeft(14, '0');

/// Why this is not a GTIN, in words a person can act on, or null if it is one.
String? gtinProblem(String digits) {
  if (!RegExp(r'^\d+$').hasMatch(digits)) return 'Digits only';
  if (![8, 12, 13, 14].contains(digits.length)) return 'A GTIN has 14 digits; a barcode number 8, 12 or 13';
  final body = digits.substring(0, digits.length - 1);
  final expected = gs1CheckDigit(body);
  if (int.parse(digits[digits.length - 1]) != expected) {
    return 'The last digit is a check digit: for these digits it must be $expected. Check the number for a typing mistake.';
  }
  return null;
}


class _FormScreen extends StatefulWidget {
  const _FormScreen({required this.title, required this.fields, required this.submit});

  final String title;
  final List<_Field> fields;
  final String submit;

  @override
  State<_FormScreen> createState() => _FormScreenState();
}

class _FormScreenState extends State<_FormScreen> {
  final _form = GlobalKey<FormState>();
  late final Map<String, TextEditingController> _text = {for (final f in widget.fields) f.key: TextEditingController()};

  @override
  void dispose() {
    for (final c in _text.values) {
      c.dispose();
    }
    super.dispose();
  }

  static String _iso(DateTime d) =>
      '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

  Future<void> _pickDate(_Field field) async {
    final now = DateTime.now();
    final picked = await showDatePicker(context: context, firstDate: DateTime(now.year - 5), lastDate: DateTime(now.year + 10), initialDate: now);
    if (picked != null) setState(() => _text[field.key]!.text = _iso(picked));
  }

  String? _check(_Field field, String? value) {
    final text = value?.trim() ?? '';
    if (text.isEmpty) return 'Required';
    if (field.gtin) return gtinProblem(text);
    if (field.digits != null) {
      if (!RegExp(r'^\d+$').hasMatch(text)) return 'Digits only';
      if (field.digits! > 0 && text.length != field.digits) return 'Exactly ${field.digits} digits';
    }
    return null;
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(widget.title)),
      body: Form(
        key: _form,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            for (final field in widget.fields) ...[
              TextFormField(
                controller: _text[field.key],
                readOnly: field.date,
                onTap: field.date ? () => _pickDate(field) : null,
                keyboardType: field.digits != null || field.gtin ? TextInputType.number : TextInputType.text,
                inputFormatters: field.digits != null || field.gtin ? [FilteringTextInputFormatter.digitsOnly] : null,
                maxLength: field.gtin ? 14 : null,
                validator: (value) => _check(field, value),
                decoration: InputDecoration(
                  labelText: field.label,
                  hintText: field.date ? 'Tap to choose' : field.hint,
                  border: const OutlineInputBorder(),
                  suffixIcon: field.date ? const Icon(Icons.calendar_today_outlined) : null,
                ),
              ),
              const SizedBox(height: 12),
            ],
            const SizedBox(height: 8),
            FilledButton(
              onPressed: () {
                if (!_form.currentState!.validate()) return;
                // A barcode number from a box goes to the ledger as the 14-digit GTIN.
                Navigator.of(context).pop({
                  for (final f in widget.fields) f.key: f.gtin ? asGtin14(_text[f.key]!.text.trim()) : _text[f.key]!.text.trim(),
                });
              },
              style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(50)),
              child: Text(widget.submit),
            ),
          ],
        ),
      ),
    );
  }
}

// ---------------------------------------------------------- pack history

class _PackHistoryScreen extends StatelessWidget {
  const _PackHistoryScreen({required this.now, required this.history});

  final PackState now;
  final List<PackState> history;

  static const _words = {
    'COMMISSIONED': 'Made',
    'IN_TRANSIT': 'In transit',
    'AT_PHARMACY': 'At the pharmacy',
    'DISPENSED': 'Sold',
    'SUSPENDED': 'Suspended (code found copied)',
    'RECALLED': 'Recalled',
  };

  static String _date(DateTime? d) => d == null
      ? ''
      : '${d.toLocal().day.toString().padLeft(2, '0')}/${d.toLocal().month.toString().padLeft(2, '0')}/${d.toLocal().year} '
          '${d.toLocal().hour.toString().padLeft(2, '0')}:${d.toLocal().minute.toString().padLeft(2, '0')}';

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Pack on the ledger')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Card(
            child: ListTile(
              title: Text(_words[now.status] ?? now.status, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w600)),
              subtitle: Text('Batch ${now.batchId ?? '?'} · held by ${now.owner ?? '?'}'
                  '${now.pendingTo == null ? '' : ' · on its way to ${now.pendingTo}'}'),
            ),
          ),
          const SizedBox(height: 12),
          const Text('EVERY VERSION ON THE LEDGER', style: TextStyle(fontSize: 11, letterSpacing: 1.2, color: Color(0xFF78858F))),
          for (final v in history)
            ListTile(
              dense: true,
              leading: const Icon(Icons.link, size: 18),
              title: Text('${_words[v.status] ?? v.status} · ${v.owner ?? ''}${v.pendingTo == null ? '' : ' → ${v.pendingTo}'}'),
              subtitle: Text('${_date(v.updatedAt)}  ·  tx ${(v.txId ?? '').padRight(10).substring(0, 10)}…',
                  style: const TextStyle(fontFamily: 'monospace', fontSize: 12)),
            ),
        ],
      ),
    );
  }
}

// ------------------------------------------------------- suspended packs

class _SuspensionsScreen extends StatefulWidget {
  const _SuspensionsScreen({required this.actions});

  final StaffActions actions;

  @override
  State<_SuspensionsScreen> createState() => _SuspensionsScreenState();
}

class _SuspensionsScreenState extends State<_SuspensionsScreen> {
  late Future<List<Suspension>> _list = widget.actions.api.suspensions();

  void _reload() => setState(() => _list = widget.actions.api.suspensions());

  Future<void> _lift(Suspension s) async {
    final sure = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Lift this suspension?'),
        actions: [
          TextButton(onPressed: () => Navigator.of(context).pop(false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.of(context).pop(true), child: const Text('Lift')),
        ],
      ),
    );
    if (sure != true || !mounted) return;
    await widget.actions._write(context, () => widget.actions.api.lift(s.serialHash), (tx) => 'Suspension lifted.\n\n${StaffActions._tx(tx)}');
    _reload();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Suspended packs'), actions: [IconButton(onPressed: _reload, icon: const Icon(Icons.refresh))]),
      body: FutureBuilder<List<Suspension>>(
        future: _list,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
          if (snapshot.hasError) return Center(child: Padding(padding: const EdgeInsets.all(24), child: Text('${snapshot.error}')));
          final list = snapshot.data!;
          if (list.isEmpty) return const Center(child: Text('No pack is suspended.'));
          return ListView(
            padding: const EdgeInsets.all(12),
            children: [
              for (final s in list)
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('Batch ${s.batchId ?? '?'} · ${s.status ?? 'unknown'}', style: const TextStyle(fontWeight: FontWeight.w600)),
                        const SizedBox(height: 4),
                        Text(s.reason),
                        const SizedBox(height: 6),
                        Text('Pack ${s.serialHash.substring(0, 12)}…  ·  tx ${(s.txId ?? '').padRight(10).substring(0, 10)}…',
                            style: const TextStyle(fontFamily: 'monospace', fontSize: 12, color: Color(0xFF78858F))),
                        Align(
                          alignment: Alignment.centerRight,
                          child: TextButton(onPressed: () => _lift(s), child: const Text('Lift suspension')),
                        ),
                      ],
                    ),
                  ),
                ),
            ],
          );
        },
      ),
    );
  }
}
