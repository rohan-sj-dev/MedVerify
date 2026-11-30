/// The staff side of the gateway: logins, and what each business does on the
/// ledger (src/routes/ on the server). Every write comes back with the ledger
/// transaction that recorded it.
library;

import 'dart:convert';

import 'package:http/http.dart' as http;

import '../api.dart';

/// Who is signed in. `role` is manufacturer, distributor, pharmacy,
/// regulator, or admin.
class StaffUser {
  const StaffUser({required this.username, required this.role, this.business, this.businessName});

  final String username;
  final String role;
  final String? business;
  final String? businessName;

  factory StaffUser.fromJson(Map<String, dynamic> json) => StaffUser(
        username: json['username'] as String,
        role: json['role'] as String,
        business: json['business'] as String?,
        businessName: json['business_name'] as String?,
      );
}

/// A pack the manufacturer just made: its serial, the code printed under the
/// DataMatrix, and what goes inside it. Shown once, never stored.
class PackLabel {
  const PackLabel({required this.serial, required this.gs1, required this.data});

  final String serial;
  final String gs1;
  final String data;

  factory PackLabel.fromJson(Map<String, dynamic> json) =>
      PackLabel(serial: json['serial'] as String, gs1: json['gs1'] as String, data: json['data'] as String);
}

class Business {
  const Business({required this.id, required this.name, required this.role});

  final String id;
  final String name;
  final String role;

  factory Business.fromJson(Map<String, dynamic> json) =>
      Business(id: json['id'] as String, name: json['name'] as String, role: json['role'] as String);
}

/// One version of a pack on the ledger.
class PackState {
  const PackState({required this.status, this.batchId, this.owner, this.pendingTo, this.updatedAt, this.txId});

  final String status;
  final String? batchId;
  final String? owner;
  final String? pendingTo;
  final DateTime? updatedAt;
  final String? txId;

  factory PackState.fromJson(Map<String, dynamic> json) => PackState(
        status: json['status'] as String,
        batchId: json['batch_id'] as String?,
        owner: json['owner'] as String?,
        pendingTo: json['pending_to'] as String?,
        updatedAt: json['updated_at'] == null ? null : DateTime.tryParse(json['updated_at'] as String),
        txId: json['tx_id'] as String?,
      );
}

/// A pack suspended because its code was found copied.
class Suspension {
  const Suspension({required this.serialHash, required this.reason, this.batchId, this.status, this.suspendedAt, this.txId});

  final String serialHash;
  final String reason;
  final String? batchId;
  final String? status;
  final DateTime? suspendedAt;
  final String? txId;

  factory Suspension.fromJson(Map<String, dynamic> json) => Suspension(
        serialHash: json['serial_hash'] as String,
        reason: json['reason'] as String,
        batchId: json['batch_id'] as String?,
        status: json['status'] as String?,
        suspendedAt: json['suspended_at'] == null ? null : DateTime.tryParse(json['suspended_at'] as String),
        txId: json['tx_id'] as String?,
      );
}

/// One transaction on the ledger, as the activity screen shows it.
class ActivityEntry {
  const ActivityEntry({
    required this.txId,
    required this.at,
    required this.event,
    required this.summary,
    this.block,
    this.actorName,
    this.actorMsp,
    this.endorsedBy = const [],
    this.batches = const [],
    this.valid = true,
  });

  final String txId;
  final DateTime at;
  final String event; // the chaincode's event name: Shipped, BatchRecalled, ...
  final String summary; // what the business did, in words
  final int? block; // null on the local chain, which has no blocks
  final String? actorName;
  final String? actorMsp;
  final List<String> endorsedBy; // organisations whose peers endorsed it
  final List<String> batches; // the batches it touched
  final bool valid; // false: the peers rejected it at validation, so it changed nothing

  factory ActivityEntry.fromJson(Map<String, dynamic> json) => ActivityEntry(
        txId: json['tx_id'] as String,
        at: DateTime.parse(json['at'] as String),
        event: json['event'] as String,
        summary: json['summary'] as String,
        block: (json['block'] as num?)?.toInt(),
        actorName: json['actor_name'] as String?,
        actorMsp: json['actor_msp'] as String?,
        endorsedBy: ((json['endorsed_by'] as List?) ?? const []).cast<String>(),
        batches: ((json['batches'] as List?) ?? const []).cast<String>(),
        valid: json['valid'] as bool? ?? true,
      );
}

class StaffApi {
  StaffApi(this.baseUrl, {http.Client? client}) : _client = client ?? http.Client();

  final String baseUrl;
  final http.Client _client;
  String? _token;
  StaffUser? user;

  // A ledger write waits for the transaction to be committed, which on Fabric takes a few seconds.
  static const _timeout = Duration(seconds: 45);

  Map<String, String> get _headers => {
        'content-type': 'application/json',
        if (_token != null) 'authorization': 'Bearer $_token',
      };

  Future<Map<String, dynamic>> _send(String method, String path, [Object? body]) async {
    final request = http.Request(method, Uri.parse('$baseUrl$path'))..headers.addAll(_headers);
    if (body != null) request.body = jsonEncode(body);
    final res = await http.Response.fromStream(await _client.send(request).timeout(_timeout));
    final json = res.body.isEmpty ? <String, dynamic>{} : jsonDecode(res.body) as Map<String, dynamic>;
    if (res.statusCode >= 200 && res.statusCode < 300) return json;
    throw ApiException(_explain(res.statusCode, json), statusCode: res.statusCode);
  }

  // The server's reason, which the chaincode often wrote: "a pharmacy may not do this".
  static String _explain(int status, Map<String, dynamic> json) {
    final detail = json['detail'];
    if (detail is String && detail.isNotEmpty) return _sentence(detail);
    if (detail is List && detail.isNotEmpty) return _sentence(detail.join('; '));
    return switch (status) {
      401 => 'Your session has ended. Sign in again.',
      503 => 'The ledger is not reachable right now. Try again shortly.',
      _ => 'The server answered $status.',
    };
  }

  static String _sentence(String text) => text[0].toUpperCase() + text.substring(1);

  // ------------------------------------------------------------------ login

  Future<StaffUser> login(String username, String password) async {
    final json = await _send('POST', '/auth/login', {'username': username, 'password': password});
    _token = json['token'] as String;
    return user = StaffUser.fromJson(json['user'] as Map<String, dynamic>);
  }

  Future<void> logout() async {
    try {
      if (_token != null) await _send('POST', '/auth/logout');
    } finally {
      _token = null;
      user = null;
    }
  }

  // ----------------------------------------------------------- manufacturer

  Future<String> registerDrug({
    required String gtin,
    required String brandName,
    required String salt,
    required String strength,
    required String dosageForm,
    bool nti = false,
  }) async =>
      (await _send('POST', '/drugs', {
        'gtin': gtin,
        'brand_name': brandName,
        'salt': salt,
        'strength': strength,
        'dosage_form': dosageForm,
        'nti': nti,
      }))['tx_id'] as String;

  Future<String> createBatch({required String batchId, required String gtin, required String mfgDate, required String expiryDate}) async =>
      (await _send('POST', '/batches', {'batch_id': batchId, 'gtin': gtin, 'mfg_date': mfgDate, 'expiry_date': expiryDate}))['tx_id']
          as String;

  /// New packs for a batch. Returns the transaction and the labels to print.
  Future<(String, List<PackLabel>)> makePacks(String batchId, int count) async {
    final json = await _send('POST', '/batches/${Uri.encodeComponent(batchId)}/units', {'count': count});
    final labels = (json['units'] as List).map((u) => PackLabel.fromJson(u as Map<String, dynamic>)).toList();
    return (json['tx_id'] as String, labels);
  }

  /// Manufacturer or distributor: send scanned packs to `to`.
  Future<String> ship(String to, List<String> codes) async =>
      (await _send('POST', '/shipments', {'to': to, 'codes': codes}))['tx_id'] as String;

  /// Manufacturer (own batch) or regulator.
  Future<String> recall(String batchId, String reason) async =>
      (await _send('POST', '/batches/${Uri.encodeComponent(batchId)}/recall', {'reason': reason}))['tx_id'] as String;

  /// Regulator only: puts a recalled batch back on sale.
  Future<String> liftRecall(String batchId, String reason) async =>
      (await _send('POST', '/batches/${Uri.encodeComponent(batchId)}/lift-recall', {'reason': reason}))['tx_id'] as String;

  // ------------------------------------------------- distributor, pharmacy

  Future<String> receive(List<String> codes) async => (await _send('POST', '/receive', {'codes': codes}))['tx_id'] as String;

  Future<String> sell(String code) async => (await _send('POST', '/dispense', {'code': code}))['tx_id'] as String;

  /// A pack now, and every version of it on the ledger, oldest first.
  Future<(PackState, List<PackState>)> lookUp(String code) async {
    final json = await _send('POST', '/units/lookup', {'code': code});
    final history = (json['history'] as List).map((h) => PackState.fromJson(h as Map<String, dynamic>)).toList();
    return (PackState.fromJson(json['unit'] as Map<String, dynamic>), history);
  }

  Future<List<Business>> businesses({String? role}) async {
    final json = await _send('GET', role == null ? '/businesses' : '/businesses?role=$role');
    return (json['businesses'] as List).map((b) => Business.fromJson(b as Map<String, dynamic>)).toList();
  }

  /// The newest transactions this business may see, or those before `before`;
  /// only one batch's when `batch` is given. Also says which ledger (fabric or
  /// local-chaincode) and, in words, what this business is shown.
  Future<({String ledger, String? scope, List<ActivityEntry> entries})> activity(
      {DateTime? before, String? batch, int limit = 50}) async {
    final query = [
      'limit=$limit',
      if (before != null) 'before=${Uri.encodeQueryComponent(before.toUtc().toIso8601String())}',
      if (batch != null && batch.isNotEmpty) 'batch=${Uri.encodeQueryComponent(batch)}',
    ].join('&');
    final json = await _send('GET', '/ledger/activity?$query');
    final entries = (json['entries'] as List).map((e) => ActivityEntry.fromJson(e as Map<String, dynamic>)).toList();
    return (ledger: json['ledger'] as String, scope: json['scope'] as String?, entries: entries);
  }

  // -------------------------------------------------------------- regulator

  Future<List<Suspension>> suspensions() async =>
      ((await _send('GET', '/suspensions'))['suspensions'] as List).map((s) => Suspension.fromJson(s as Map<String, dynamic>)).toList();

  Future<String> lift(String serialHash) async => (await _send('POST', '/suspensions/$serialHash/lift'))['tx_id'] as String;

  void close() => _client.close();
}
