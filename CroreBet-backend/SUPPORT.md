# Crorebet Support

## Using the inbox

1. In the admin panel open **Support → Automatic answers**. Edit up to six question and answer pairs and save. Open Support again in the app to load the new list.
2. The app lets the customer choose a question or type one. The server matches the text locally to an FAQ using keywords and example phrases. It has no external AI dependency. An unfamiliar question offers contact with support. Deposit and withdrawal prompts can show the most recent matching request for that account. These checks only read payment records.
3. Asking a question saves a private draft. **Contact support** shares the current question, answer and optional attachment with the admin inbox. A direct message also creates a ticket. Each customer can have one open ticket.
4. Select a pending ticket and choose **Take over chat** to reply. The assistant stays paused while a ticket is open. Return the ticket to the queue if someone else should handle it. The assigned agent can mark it solved after the customer confirms. Further messages clear that confirmation.

## Release

- Back up PostgreSQL. In the backend run `npm ci`, `npx prisma generate` and `npm run build`. Apply `npx prisma migrate deploy` before starting the new API. Migration `20261223090000_support_tickets` groups existing messages into tickets. Avoid writes from the previous API during migration.
- Release the admin build with the API. The support inbox uses ticket IDs. Serve the admin panel with its authenticated API session and forward `/api/support/` including cookies, authorization and multipart bodies. Allow at least 12 MiB per request at the proxy and a read timeout over 20 seconds for live refresh.
- Run `flutter pub get` and supply the deployed HTTPS API origin with `--dart-define=API_BASE_URL=...` on the Flutter release build.
- The app accepts one JPEG, PNG, WebP or MP4 up to 10 MiB per message. Media is stored in PostgreSQL. Include it in capacity, retention and backup planning.
- Agent replies and solved tickets request Firebase notifications. Test delivery and notification taps on a signed-in device with notifications enabled before release.
- Local API tests may set `DISABLE_LOCAL_SCHEDULER=true` to pause scheduled jobs. Normal startup runs the scheduler. Production ignores the test flag.

## Repeating the tests

- In the backend, point `DATABASE_URL` at a dedicated disposable PostgreSQL database with a schema named `cb_support_test_local`. Use `NODE_ENV=test`, run `npx prisma migrate deploy`, then `node --import tsx --test test/supportQuestions.test.ts test/supportFlow.test.ts`. The integration test changes FAQ settings in that schema and removes its test data.
- In the app run `flutter test test/support_screen_test.dart test/notification_channel_test.dart`.
- In the admin project run `npm run build`. With test accounts, verify that a new ticket arrives, image and MP4 attachments open, takeover blocks other agents, and the customer sees the reply and can confirm before closure.
