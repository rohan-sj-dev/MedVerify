/// Staff sign in, and see what their business can do on the ledger.
///
///   manufacturer  register drugs, create batches, make packs, ship, recall
///   distributor   receive, ship
///   pharmacy      receive, sell
///   regulator     review suspended packs, recall any batch, lift a recall
///
/// Everyone can look a pack up. The server checks the role again, and the
/// chaincode a third time, so these menus are a convenience, not the rule.
library;

import 'package:flutter/material.dart';

import '../api.dart';
import 'activity_screen.dart';
import 'staff_actions.dart';
import 'staff_api.dart';

class StaffLoginScreen extends StatefulWidget {
  const StaffLoginScreen({super.key, required this.baseUrl});

  final String baseUrl;

  @override
  State<StaffLoginScreen> createState() => _StaffLoginScreenState();
}

class _StaffLoginScreenState extends State<StaffLoginScreen> {
  final _username = TextEditingController();
  final _password = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _username.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _signIn() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    final api = StaffApi(widget.baseUrl);
    try {
      final user = await api.login(_username.text.trim(), _password.text);
      if (!mounted) return;
      await Navigator.of(context).pushReplacement(MaterialPageRoute(builder: (_) => StaffHome(api: api, user: user)));
    } on ApiException catch (err) {
      api.close();
      if (mounted) setState(() => _error = err.message);
    } catch (_) {
      api.close();
      if (mounted) setState(() => _error = 'Could not reach the server at ${widget.baseUrl}.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Staff sign in')),
      body: ListView(
        padding: const EdgeInsets.all(24),
        children: [
          TextField(
            controller: _username,
            autocorrect: false,
            textInputAction: TextInputAction.next,
            decoration: const InputDecoration(labelText: 'Username', border: OutlineInputBorder()),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _password,
            obscureText: true,
            onSubmitted: (_) => _signIn(),
            decoration: const InputDecoration(labelText: 'Password', border: OutlineInputBorder()),
          ),
          if (_error != null) ...[
            const SizedBox(height: 12),
            Text(_error!, style: const TextStyle(color: Color(0xFFA8372A))),
          ],
          const SizedBox(height: 20),
          FilledButton(
            onPressed: _busy ? null : _signIn,
            style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(50)),
            child: _busy
                ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))
                : const Text('Sign in'),
          ),
        ],
      ),
    );
  }
}

/// One thing the signed-in business can do.
typedef _Action = ({String label, IconData icon, Future<void> Function(BuildContext) run});

class StaffHome extends StatelessWidget {
  const StaffHome({super.key, required this.api, required this.user});

  final StaffApi api;
  final StaffUser user;

  static const _roleNames = {
    'manufacturer': 'Manufacturer',
    'distributor': 'Distributor',
    'pharmacy': 'Pharmacy',
    'regulator': 'Regulator',
    'admin': 'Administrator',
  };

  List<_Action> _actions() {
    final a = StaffActions(api);
    final lookUp = (label: 'Look up a pack', icon: Icons.manage_search, run: a.lookUp);
    final activity = (
      label: 'Ledger activity',
      icon: Icons.receipt_long_outlined,
      run: (BuildContext context) => Navigator.of(context).push<void>(MaterialPageRoute(builder: (_) => ActivityScreen(api: api))),
    );
    final ship = (label: 'Ship packs', icon: Icons.local_shipping_outlined, run: a.ship);
    final receive = (label: 'Receive packs', icon: Icons.inventory_2_outlined, run: a.receive);
    final recall = (label: 'Recall a batch', icon: Icons.report_outlined, run: a.recall);
    return switch (user.role) {
      'manufacturer' => [
          (label: 'Register a drug', icon: Icons.medication_outlined, run: a.registerDrug),
          (label: 'Create a batch', icon: Icons.add_box_outlined, run: a.createBatch),
          (label: 'Make packs', icon: Icons.qr_code_2, run: a.makePacks),
          ship,
          recall,
          lookUp,
          activity,
        ],
      'distributor' => [receive, ship, lookUp, activity],
      'pharmacy' => [
          receive,
          (label: 'Sell a pack', icon: Icons.shopping_bag_outlined, run: a.sell),
          lookUp,
          activity,
        ],
      'regulator' => [
          (label: 'Suspended packs', icon: Icons.pause_circle_outline, run: a.suspensions),
          recall,
          (label: 'Lift a recall', icon: Icons.restore, run: a.liftRecall),
          lookUp,
          activity,
        ],
      _ => [],
    };
  }

  Future<void> _signOut(BuildContext context) async {
    await api.logout().catchError((_) {});
    api.close();
    if (context.mounted) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final actions = _actions();
    return Scaffold(
      appBar: AppBar(
        title: Text(user.businessName ?? user.username),
        actions: [IconButton(onPressed: () => _signOut(context), icon: const Icon(Icons.logout), tooltip: 'Sign out')],
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text(_roleNames[user.role] ?? user.role, style: const TextStyle(color: Color(0xFF47555F))),
          const SizedBox(height: 12),
          if (actions.isEmpty)
            const Card(
              child: Padding(
                padding: EdgeInsets.all(16),
                child: Text('Nothing to do here with an administrator login.'),
              ),
            ),
          for (final action in actions)
            Card(
              child: ListTile(
                leading: Icon(action.icon, color: const Color(0xFF1D3F73)),
                title: Text(action.label, style: const TextStyle(fontWeight: FontWeight.w600)),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => action.run(context),
              ),
            ),
        ],
      ),
    );
  }
}
