# Demo account

The sign-in page shows a demo account with its email and password already filled in. A visitor only has to press **Sign in** to try StudyForge.

| Setting (backend env) | Default |
|---|---|
| `DEMO_ACCOUNT_ENABLED` | `true` (`false` turns the demo off) |
| `DEMO_ACCOUNT_EMAIL` | `demo@example.com` |
| `DEMO_ACCOUNT_PASSWORD` | `demo1234` |
| `DEMO_ACCOUNT_NAME` | `Demo Student` |

## Behaviour

- `GET /api/auth-providers` returns `demo: { email, password }`, which the login page pre-fills. This is public on purpose.
- The account is created on its first sign-in, as a verified, plain `USER`. Serverless deployments need no seed step.
- Every new server process checks the account on its first demo sign-in:
  - a changed password is set back to the configured one;
  - a role other than `USER` is set back to `USER`.
- For the demo user, the following are refused with `403 DEMO_ACCOUNT_LOCKED`, so one visitor cannot lock the others out:
  - change password or email;
  - set password;
  - delete the account;
  - link or unlink a sign-in method.
- Everything inside the demo account (documents, chats, exams, the AI key) is shared by everyone who uses it. Do not put private data or a paid API key there.
