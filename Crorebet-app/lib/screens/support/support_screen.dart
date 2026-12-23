import 'dart:async';

import 'package:dio/dio.dart';
import 'package:file_selector/file_selector.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../../services/api_service.dart';

const _pine = Color(0xFF064632);
const _cream = Color(0xFFFAF0DB);
const _ink = Color(0xFF123A30);
const _muted = Color(0xFF49655D);
const _gold = Color(0xFFF5CE77);
typedef _Json = Map<String, dynamic>;

class SupportScreen extends StatefulWidget {
  const SupportScreen({super.key, this.api, this.ticketId});
  final ApiService? api;
  final int? ticketId;
  @override
  State<SupportScreen> createState() => _SupportScreenState();
}

class _SupportScreenState extends State<SupportScreen>
    with WidgetsBindingObserver {
  late final _api = widget.api ?? ApiService();
  final _input = TextEditingController();
  final _scroll = ScrollController();
  List<_Json> _topics = [], _tickets = [];
  _Json? _draft, _ticket;
  XFile? _file;
  bool _busy = false, _loading = true, _chat = false, _paused = false;
  String? _error, _network;
  CancelToken? _request;
  Timer? _timer;
  int? _viewId;
  bool get _active => _ticket != null && _ticket!['status'] != 'solved';
  bool get _human => _ticket?['status'] == 'in_progress';
  List<_Json> get _messages =>
      ((_ticket?['messages'] as List?) ?? []).cast<_Json>();
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _viewId = widget.ticketId;
    _initial();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _request?.cancel();
    _timer?.cancel();
    _scroll.dispose();
    _input.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _paused = state != AppLifecycleState.resumed;
    if (_paused) {
      _timer?.cancel();
      _request?.cancel();
    } else if (!_busy && (_loading || _chat)) {
      _load(initial: _loading);
    }
  }

  Future<void> _initial() async {
    try {
      final topics = await _api.getSupportQuestions();
      if (!mounted) return;
      setState(() => _topics = topics.cast<_Json>());
    } catch (_) {
      if (mounted) {
        setState(
          () => _error =
              'Could not load the topics. You can still contact support.',
        );
      }
    }
    if (mounted) await _load(initial: true);
  }

  Future<void> _load({
    bool wait = false,
    bool initial = false,
    bool open = false,
  }) async {
    _timer?.cancel();
    _request?.cancel();
    final token = _request = CancelToken();
    var failed = false;
    try {
      final inbox = await _api.supportInbox(
        ticketId: _viewId,
        wait: wait,
        cancel: token,
      );
      if (!mounted || token.isCancelled) return;
      final before = _messages.lastOrNull?['id'];
      final oldStatus = _ticket?['status'];
      setState(() {
        _tickets = (inbox['tickets'] as List).cast<_Json>();
        _ticket = inbox['current'] as _Json?;
        _network = null;
        if (open ||
            (initial && _viewId != null) ||
            (_active && (_viewId == null || _viewId == _ticket?['id']))) {
          _chat = true;
          _draft = null;
        }
      });
      if (_chat &&
          (initial ||
              open ||
              before != _messages.lastOrNull?['id'] ||
              oldStatus != _ticket?['status'])) {
        _bottom();
      }
    } catch (e) {
      if (!mounted || token.isCancelled) return;
      if (e is DioException && e.response?.statusCode == 404) {
        _viewId = null;
      }
      failed = true;
      setState(() => _network = 'Unable to refresh chat. Reconnecting…');
    } finally {
      if (mounted && !token.isCancelled) {
        setState(() => _loading = false);
        if (!_paused && (_chat || failed)) {
          _timer = Timer(
            failed
                ? const Duration(seconds: 8)
                : const Duration(milliseconds: 200),
            () => _load(wait: !failed),
          );
        }
      }
    }
  }

  void _bottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && _scroll.hasClients) {
        _scroll.jumpTo(_scroll.position.maxScrollExtent);
      }
    });
  }

  Future<void> _run(Future<void> Function() work) async {
    if (_busy) return;
    _timer?.cancel();
    _request?.cancel();
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await work();
    } catch (e) {
      if (!mounted) return;
      final body = e is DioException ? e.response?.data : null;
      setState(
        () => _error = body is Map && body['message'] is String
            ? body['message']
            : 'Could not send. Please try again.',
      );
      if (e is DioException && e.response?.statusCode == 409) _viewId = null;
      await _load();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _ask(String text) {
    if (text.trim().isEmpty) return;
    _run(() async {
      final result = await _api.askSupport(text.trim());
      if (!mounted) return;
      _input.clear();
      FocusManager.instance.primaryFocus?.unfocus();
      setState(() => _draft = result);
      _bottom();
    });
  }

  void _topicsView() {
    final id = _draft?['id'];
    if (id != null) unawaited(_api.dismissSupportAnswer(id).catchError((_) {}));
    _timer?.cancel();
    _request?.cancel();
    _input.clear();
    setState(() {
      _draft = null;
      _file = null;
      _error = null;
      _chat = false;
      _viewId = null;
    });
    _load();
  }

  void _send({bool handoff = false}) {
    final text = _input.text.trim();
    if (!handoff && text.isEmpty && _file == null) return;
    _run(() async {
      final bytes = await _file?.readAsBytes();
      if (!mounted) return;
      await _api.sendSupportMessage(
        text,
        draftId: _draft?['id'],
        ticketId: _active ? _ticket!['id'] : null,
        attachment: bytes,
      );
      if (!mounted) return;
      _input.clear();
      setState(() {
        _chat = true;
        _draft = null;
        _file = null;
        _viewId = null;
      });
      await _load(open: true);
    });
  }

  Future<void> _pick() async {
    try {
      const types = XTypeGroup(
        label: 'Receipt or video',
        extensions: ['jpg', 'jpeg', 'png', 'webp', 'mp4'],
        mimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'video/mp4'],
      );
      final file = await openFile(acceptedTypeGroups: [types]);
      if (file == null || !mounted) return;
      final size = await file.length();
      if (!mounted) return;
      if (size <= 0 || size > 10 * 1024 * 1024) {
        setState(() => _error = 'Choose a file up to 10 MB.');
        return;
      }
      setState(() {
        _file = file;
        _error = null;
      });
    } catch (_) {
      if (mounted) {
        setState(
          () => _error = 'Unable to open file. Try a JPEG, PNG, WebP or MP4.',
        );
      }
    }
  }

  Future<void> _history() async {
    final id = await showModalBottomSheet<int>(
      context: context,
      backgroundColor: _cream,
      builder: (context) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            const Padding(
              padding: EdgeInsets.all(16),
              child: Text(
                'Support history',
                style: TextStyle(
                  color: _ink,
                  fontSize: 18,
                  fontWeight: FontWeight.bold,
                ),
              ),
            ),
            for (final t in _tickets)
              ListTile(
                title: Text(
                  'CB-${t['id']} · ${t['topic']}',
                  style: const TextStyle(color: _ink),
                ),
                subtitle: Text(
                  _label(t['status']),
                  style: const TextStyle(color: _muted),
                ),
                onTap: () => Navigator.pop(context, t['id']),
              ),
          ],
        ),
      ),
    );
    if (!mounted || id == null) return;
    setState(() {
      _viewId = id;
      _loading = true;
      _file = null;
      _draft = null;
      _input.clear();
    });
    await _load(open: true);
  }

  String _label(String status) => switch (status) {
    'in_progress' => 'In progress',
    'solved' => 'Solved',
    _ => 'Pending',
  };
  Widget _bubble(
    String text, {
    bool mine = false,
    String? author,
    _Json? message,
  }) {
    final time = DateTime.tryParse(message?['createdAt'] ?? '')?.toLocal();
    final color = mine ? Colors.white : _ink;
    final media = message?['attachmentType'] as String?;
    return Align(
      alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        constraints: BoxConstraints(
          maxWidth: MediaQuery.sizeOf(context).width * .83,
        ),
        margin: const EdgeInsets.only(bottom: 12),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        decoration: BoxDecoration(
          color: mine ? _pine : Colors.white,
          borderRadius: BorderRadius.only(
            topLeft: Radius.circular(mine ? 16 : 4),
            topRight: Radius.circular(mine ? 4 : 16),
            bottomLeft: const Radius.circular(16),
            bottomRight: const Radius.circular(16),
          ),
          boxShadow: const [
            BoxShadow(
              color: Color(0x130E3726),
              blurRadius: 4,
              offset: Offset(0, 2),
            ),
          ],
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            if (author != null)
              Text(
                author,
                style: const TextStyle(
                  color: _muted,
                  fontWeight: FontWeight.bold,
                  fontSize: 12,
                ),
              ),
            Text(
              text,
              style: TextStyle(color: color, height: 1.45, fontSize: 15),
            ),
            if (media != null)
              TextButton.icon(
                onPressed: media.startsWith('image/')
                    ? () => _image(message!['id'])
                    : null,
                icon: Icon(
                  media.startsWith('image/')
                      ? Icons.image_outlined
                      : Icons.videocam_outlined,
                  color: color,
                ),
                label: Text(
                  media.startsWith('image/') ? 'View image' : 'Video sent',
                  style: TextStyle(color: color),
                ),
              ),
            if (time != null)
              Text(
                '${MaterialLocalizations.of(context).formatShortDate(time)} · ${TimeOfDay.fromDateTime(time).format(context)}${mine && message?['read'] == true ? ' · Seen' : ''}',
                style: TextStyle(
                  fontSize: 11,
                  color: mine ? Colors.white70 : _muted,
                ),
              ),
          ],
        ),
      ),
    );
  }

  void _image(String id) {
    final request = _api.supportImage(id);
    showDialog<void>(
      context: context,
      builder: (context) => Dialog(
        child: Stack(
          children: [
            FutureBuilder<Uint8List>(
              future: request,
              builder: (context, s) {
                if (s.hasError) {
                  return const Padding(
                    padding: EdgeInsets.all(36),
                    child: Text('Image unavailable'),
                  );
                }
                if (!s.hasData) {
                  return const Padding(
                    padding: EdgeInsets.all(48),
                    child: CircularProgressIndicator(),
                  );
                }
                return InteractiveViewer(
                  child: Image.memory(
                    s.data!,
                    cacheWidth: 1200,
                    errorBuilder: (_, _, _) => const Text('Image unavailable'),
                  ),
                );
              },
            ),
            const Positioned(right: 0, top: 0, child: CloseButton()),
          ],
        ),
      ),
    );
  }

  Widget _button(String text, VoidCallback action, {bool primary = false}) =>
      Padding(
        padding: const EdgeInsets.only(bottom: 8),
        child: FilledButton(
          onPressed: _busy ? null : action,
          style: FilledButton.styleFrom(
            backgroundColor: primary ? _pine : const Color(0xFFFFFAF0),
            foregroundColor: primary ? Colors.white : _pine,
            minimumSize: const Size.fromHeight(48),
            side: BorderSide(color: primary ? _pine : const Color(0xFFD8C79F)),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(11),
            ),
          ),
          child: Text(text, textAlign: TextAlign.center),
        ),
      );
  Widget _selectedFile() => ListTile(
    leading: const Icon(Icons.attachment, color: _pine),
    title: Text(
      _file!.name,
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      style: const TextStyle(color: _pine),
    ),
    trailing: IconButton(
      onPressed: _busy ? null : () => setState(() => _file = null),
      icon: const Icon(Icons.close, color: _pine),
      tooltip: 'Remove attachment',
    ),
  );
  List<Widget> _bot() {
    if (_draft != null) {
      return [
        _bubble(_draft!['question'], mine: true),
        _bubble(_draft!['answer']),
        if (_file != null)
          _selectedFile()
        else
          _button('Attach receipt or video', _pick),
        _button('Contact support →', () => _send(handoff: true), primary: true),
        _button('That helped, thank you', _topicsView),
        TextButton(
          onPressed: _busy ? null : _topicsView,
          child: const Text(
            'Choose another question',
            style: TextStyle(color: _pine),
          ),
        ),
      ];
    }
    const icons = [
      Icons.account_balance_wallet_outlined,
      Icons.north_east,
      Icons.receipt_long_outlined,
      Icons.card_giftcard,
      Icons.lock_outline,
      Icons.more_horiz,
    ];
    return [
      _bubble('Hello! How can I help you today?'),
      for (final (i, item) in _topics.indexed)
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Material(
            color: const Color(0xFFFFFAF0),
            shape: RoundedRectangleBorder(
              side: const BorderSide(color: Color(0xFFD8C79F)),
              borderRadius: BorderRadius.circular(12),
            ),
            child: ListTile(
              leading: Container(
                padding: const EdgeInsets.all(6),
                decoration: BoxDecoration(
                  color: const Color(0xFFF5E6C5),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Icon(
                  icons[i % icons.length],
                  size: 18,
                  color: const Color(0xFF715319),
                ),
              ),
              title: Text(
                item['question'],
                style: const TextStyle(
                  color: _pine,
                  fontWeight: FontWeight.w600,
                ),
              ),
              trailing: const Icon(Icons.chevron_right, color: _pine),
              onTap: _busy ? null : () => _ask(item['question']),
            ),
          ),
        ),
      TextButton(
        onPressed: _busy
            ? null
            : () {
                setState(() {
                  _chat = true;
                  _ticket = null;
                  _viewId = null;
                });
              },
        child: const Text(
          'Other problem — contact support',
          style: TextStyle(color: _pine),
        ),
      ),
      if (_tickets.isNotEmpty) _button('View support conversation', _history),
    ];
  }

  List<Widget> _conversation() {
    if (_ticket == null) {
      return [
        _bubble(
          'Describe your problem or attach a receipt. Sending it will create a support ticket.',
        ),
        _button('Back to questions', _topicsView),
      ];
    }
    final messages = _messages;
    final firstReply = messages.indexWhere((m) => m['sender'] == 'admin');
    return [
      for (final (i, m) in messages.indexed) ...[
        if (_human && i == firstReply)
          _bubble('${_ticket!['agentName']} joined · Assistant paused'),
        _bubble(
          m['message'],
          mine: m['sender'] == 'user',
          message: m,
          author: m['sender'] == 'user'
              ? null
              : m['sender'] == 'assistant'
              ? 'Assistant'
              : 'Support team',
        ),
      ],
      if (_human && firstReply == -1)
        _bubble('${_ticket!['agentName']} joined · Assistant paused'),
      if (!_active) ...[
        const Center(
          child: Text(
            '✓ Ticket solved',
            style: TextStyle(color: _pine, fontWeight: FontWeight.bold),
          ),
        ),
        const SizedBox(height: 12),
        _button('Back to topics', _topicsView, primary: true),
      ] else if (!_human)
        _bubble(
          'Your request is with the support team. You can add details here.',
        )
      else if (_ticket!['confirmed'] == true)
        _bubble('Thank you. Your agent can now close the ticket.')
      else if (_messages.lastOrNull?['sender'] == 'admin')
        _button(
          'Yes, my issue is resolved',
          () => _run(() async {
            await _api.confirmSupport(_ticket!['id']);
            if (mounted) await _load(open: true);
          }),
          primary: true,
        ),
    ];
  }

  Widget _composer() => SafeArea(
    top: false,
    child: Padding(
      padding: const EdgeInsets.fromLTRB(12, 4, 8, 10),
      child: Column(
        children: [
          if (_file != null) _selectedFile(),
          Row(
            children: [
              if (_chat)
                IconButton(
                  onPressed: _busy ? null : _pick,
                  icon: const Icon(Icons.attach_file, color: _pine),
                  tooltip: 'Attach image or MP4 up to 10 MB',
                ),
              Expanded(
                child: TextField(
                  controller: _input,
                  enabled: !_busy,
                  maxLength: _chat ? 4000 : 1000,
                  style: const TextStyle(color: _ink),
                  cursorColor: _pine,
                  textInputAction: TextInputAction.send,
                  onSubmitted: (_) => _chat ? _send() : _ask(_input.text),
                  decoration: InputDecoration(
                    filled: true,
                    fillColor: Colors.white,
                    hintText: _chat
                        ? 'Type your message...'
                        : 'Ask a question…',
                    hintStyle: const TextStyle(color: _muted),
                    counterText: '',
                    enabledBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(15),
                      borderSide: const BorderSide(color: Color(0xFFD8C79F)),
                    ),
                    focusedBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(15),
                      borderSide: const BorderSide(color: _pine),
                    ),
                  ),
                ),
              ),
              IconButton(
                onPressed: _busy
                    ? null
                    : () => _chat ? _send() : _ask(_input.text),
                icon: const Icon(Icons.send_rounded, color: _pine),
                tooltip: 'Send',
              ),
            ],
          ),
        ],
      ),
    ),
  );
  @override
  Widget build(BuildContext context) {
    final agent = _chat && _human;
    return Scaffold(
      backgroundColor: _cream,
      appBar: AppBar(
        backgroundColor: _pine,
        foregroundColor: Colors.white,
        toolbarHeight: 74,
        titleSpacing: 0,
        title: Row(
          children: [
            const CircleAvatar(
              radius: 19,
              backgroundColor: _gold,
              child: CircleAvatar(
                radius: 18,
                backgroundColor: _pine,
                child: Text(
                  'CB',
                  style: TextStyle(
                    fontFamily: 'serif',
                    fontWeight: FontWeight.bold,
                    fontStyle: FontStyle.italic,
                    color: _gold,
                  ),
                ),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'Crorebet Support',
                    style: TextStyle(
                      fontFamily: 'serif',
                      fontWeight: FontWeight.bold,
                      fontSize: 18,
                      letterSpacing: 0,
                      color: Colors.white,
                    ),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  Text(
                    agent
                        ? '${_ticket!['agentName']} · Support agent'
                        : _chat
                        ? 'Support team'
                        : 'Chat assistant',
                    style: const TextStyle(
                      fontFamily: 'sans-serif',
                      fontSize: 12,
                      letterSpacing: 0,
                      color: Color(0xFFD4EDDC),
                    ),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ],
              ),
            ),
          ],
        ),
        actions: [
          if (_tickets.isNotEmpty)
            IconButton(
              onPressed: _busy || _loading ? null : _history,
              tooltip: 'Support history',
              icon: const Icon(Icons.history),
            ),
        ],
      ),
      body: Column(
        children: [
          if (_network != null || _error != null)
            Padding(
              padding: const EdgeInsets.all(8),
              child: Text(
                _error ?? _network!,
                style: const TextStyle(color: Color(0xFF972D28)),
              ),
            ),
          if (_busy || _loading) const LinearProgressIndicator(color: _pine),
          if (_chat && _ticket != null)
            Container(
              margin: const EdgeInsets.fromLTRB(14, 10, 14, 0),
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                border: Border.all(color: const Color(0xFFD9C698)),
                borderRadius: BorderRadius.circular(10),
              ),
              child: Wrap(
                alignment: WrapAlignment.spaceBetween,
                spacing: 8,
                runSpacing: 4,
                children: [
                  Text(
                    'Ticket #CB-${_ticket!['id']}',
                    style: const TextStyle(
                      color: _ink,
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                  Text(
                    _label(_ticket!['status']),
                    style: const TextStyle(
                      color: Color(0xFF72500A),
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                ],
              ),
            ),
          Expanded(
            child: ListView(
              controller: _scroll,
              padding: const EdgeInsets.all(16),
              children: _loading
                  ? []
                  : _chat
                  ? _conversation()
                  : _bot(),
            ),
          ),
          if (!_loading &&
              (_chat ? (_ticket == null || _active) : _draft == null))
            _composer(),
        ],
      ),
    );
  }
}
