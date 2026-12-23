import 'dart:async';

import 'package:crorebet_app/screens/support/support_screen.dart';
import 'package:crorebet_app/services/api_service.dart';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

class TestSupport implements ApiService {
  Map<String, dynamic>? current;
  String? sent;
  String? draft;
  bool fail = false;
  @override
  Future<List<dynamic>> getSupportQuestions() async => [
    for (final name in [
      'Missing deposit',
      'Withdrawal status',
      'Bid history',
      'Referral code',
      'Account access',
      'Other problem',
    ])
      {'question': name, 'answer': 'Check your passbook.'},
  ];
  @override
  Future<Map<String, dynamic>> supportInbox({
    int? ticketId,
    bool wait = false,
    CancelToken? cancel,
  }) async {
    if (wait) {
      final result = Completer<void>();
      final timer = Timer(const Duration(seconds: 2), result.complete);
      cancel?.whenCancel.then((_) {
        timer.cancel();
        if (!result.isCompleted) result.complete();
      });
      await result.future;
    }
    return {
      'tickets': [if (current != null) current!],
      'current': current,
    };
  }

  @override
  Future<Map<String, dynamic>> askSupport(String question) async => {
    'id': 'draft',
    'question': question,
    'answer': 'Check your passbook.',
  };
  @override
  Future<void> dismissSupportAnswer(String id) async {}
  @override
  Future<void> sendSupportMessage(
    String message, {
    String? draftId,
    int? ticketId,
    Uint8List? attachment,
  }) async {
    if (fail) throw Exception('offline');
    sent = message;
    draft = draftId;
    current = {
      'id': 1042,
      'topic': 'Missing deposit',
      'status': 'pending',
      'messages': [
        {
          'id': '1',
          'sender': 'user',
          'message': message.isEmpty ? 'Missing deposit' : message,
        },
        if (draftId != null)
          {'id': '2', 'sender': 'assistant', 'message': 'Check your passbook.'},
      ],
    };
  }

  @override
  Future<void> confirmSupport(int ticketId) async {
    current = {...current!, 'confirmed': true};
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

Future<void> start(WidgetTester tester, TestSupport api) async {
  tester.view.physicalSize = const Size(1080, 2340);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(
    MaterialApp(
      theme: ThemeData.dark(),
      home: SupportScreen(api: api),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('dark theme, six topics, automatic answer and self-service', (
    tester,
  ) async {
    final api = TestSupport();
    await start(tester, api);
    expect(
      tester
          .widget<Text>(find.text('Hello! How can I help you today?'))
          .style
          ?.color,
      const Color(0xff123a30),
    );
    expect(find.byType(ListTile), findsNWidgets(6));
    expect(find.text('Check your passbook.'), findsNothing);
    await tester.tap(find.text('Missing deposit'));
    await tester.pumpAndSettle();
    expect(find.text('Check your passbook.'), findsOneWidget);
    expect(
      tester.widget<Text>(find.text('Missing deposit')).style?.color,
      Colors.white,
    );
    expect(
      tester.getTopLeft(find.text('Missing deposit')).dy,
      lessThan(tester.getTopLeft(find.text('Check your passbook.')).dy),
    );
    await tester.tap(find.text('That helped, thank you'));
    await tester.pumpAndSettle();
    expect(find.byType(ListTile), findsNWidgets(6));
    expect(api.sent, isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets(
    'typed question to handoff, live agent, user confirmation and closure',
    (tester) async {
      final api = TestSupport();
      await start(tester, api);
      final field = tester.widget<TextField>(find.byType(TextField));
      expect(field.style?.color, const Color(0xff123a30));
      expect(field.decoration?.hintStyle?.color, const Color(0xff49655d));
      await tester.enterText(find.byType(TextField), 'Missing deposit');
      await tester.tap(find.byTooltip('Send'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Contact support →'));
      await tester.pumpAndSettle();
      expect(api.draft, 'draft');
      expect(find.text('Ticket #CB-1042'), findsOneWidget);
      expect(find.text('Check your passbook.'), findsOneWidget);
      expect(find.text('Pending'), findsOneWidget);
      api.current = {
        ...api.current!,
        'agentName': 'Meera',
        'status': 'in_progress',
        'messages': [
          ...api.current!['messages'],
          {
            'id': '3',
            'sender': 'admin',
            'message': 'Please check your account.',
          },
        ],
      };
      await tester.pump(const Duration(seconds: 1));
      await tester.pump(const Duration(seconds: 3));
      await tester.pumpAndSettle();
      expect(find.text('Meera joined · Assistant paused'), findsOneWidget);
      await tester.tap(find.text('Yes, my issue is resolved'));
      await tester.pumpAndSettle();
      expect(api.current!['confirmed'], true);
      api.current = {...api.current!, 'status': 'solved'};
      await tester.pump(const Duration(seconds: 1));
      await tester.pump(const Duration(seconds: 3));
      await tester.pumpAndSettle();
      expect(find.text('✓ Ticket solved'), findsOneWidget);
      expect(find.byType(TextField), findsNothing);
      await tester.tap(find.text('Back to topics'));
      await tester.pumpAndSettle();
      expect(find.byType(ListTile), findsNWidgets(6));
      await tester.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets('direct message, failed send preserves draft, retry', (
    tester,
  ) async {
    final api = TestSupport()..fail = true;
    await start(tester, api);
    await tester.ensureVisible(find.text('Other problem — contact support'));
    await tester.tap(find.text('Other problem — contact support'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'Hello support');
    await tester.tap(find.byTooltip('Send'));
    await tester.pumpAndSettle();
    expect(find.text('Hello support'), findsOneWidget);
    expect(find.text('Could not send. Please try again.'), findsOneWidget);
    api.fail = false;
    await tester.tap(find.byTooltip('Send'));
    await tester.pumpAndSettle();
    expect(api.sent, 'Hello support');
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
