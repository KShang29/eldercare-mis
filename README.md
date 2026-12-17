# ElderCare MIS

ElderCare MIS is a reference management information system for eldercare foundations, nonprofits, and community-service teams. It connects donors, staff, suppliers, events, gifts, and financial records in a MySQL database with an Express web interface.

The project grew out of Team Catalyst’s System Analysis and Design project for the ElderCare Foundation. This edition uses fictional demo records and generic branding.

| Portal | Workflows |
| --- | --- |
| Visitor | Browse services, activities, and gifts |
| Donor | Record donations, update a profile, leave feedback, and track gift deliveries |
| Employee | Review a schedule, event assignments, and payables |
| Supplier | Review supplied products, inventory, payables, and deliveries |
| Manager | Maintain records, manage event assignments, use the analytics builder or AI assistant, and export a financial CSV |

## Run locally

1. Install Node.js 22 or later with npm and MySQL 8.4 or later.
2. Connect as a MySQL administrator and create an empty database and dedicated local account. Replace the example password with a value of your own.

   ```sql
   CREATE DATABASE eldercare_mis CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
   CREATE USER 'eldercare_app'@'localhost' IDENTIFIED BY 'replace-with-a-strong-password';
   GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, REFERENCES ON eldercare_mis.* TO 'eldercare_app'@'localhost';
   ```

3. Copy `.env.example` to `.env` and fill in `DB_PASSWORD`, `SESSION_SECRET`, and `MANAGER_PASSWORD`. Set `DEMO_PORTAL_PASSWORD` if you plan to load demo records. Manager and portal passwords are 12–128 characters. Generate a random session secret with `node -p "require('node:crypto').randomBytes(32).toString('hex')"`. For a MySQL server using TLS, set `DB_SSL_CA` to its trusted CA certificate, such as the server-generated `ca.pem` on a local installation.
4. Install dependencies and initialize the demo database.

   ```sh
   npm ci
   npm run db:setup -- --demo
   npm start
   ```

   Run `npm run db:setup` on an empty database for a schema without demo records. Setup checks for existing tables before proceeding. If initial setup is interrupted during table creation, create a fresh empty database and update `DB_NAME` before retrying.

5. Open <http://127.0.0.1:3000>. Sign in as `manager` with `MANAGER_PASSWORD`. The demo portal users use the password you set in `DEMO_PORTAL_PASSWORD`.

| Demo email | Role |
| --- | --- |
| `donor@example.test` | Donor |
| `employee@example.test` | Employee |
| `supplier@example.test` | Supplier |
| `partner@example.test` | Donor and supplier |

For another portal user, create the corresponding donor, employee, or supplier in the manager workspace. Roles share a personnel record when the email matches. Set the portal password from a terminal with:

```sh
npm run account:set -- person@example.test
```

## AI database assistant

Configure one or more providers in `.env`, restart the app, and open **Manager Dashboard → Analytics → AI database assistant**. The provider menu lists which options are ready. Use `AI_DEFAULT_PROVIDER` to set the initial choice. If that provider needs setup, the app selects the first configured provider. DeepSeek is the default example.

| Provider | Required settings | Model and endpoint |
| --- | --- | --- |
| [DeepSeek](https://api-docs.deepseek.com/api/create-chat-completion/) | `DEEPSEEK_API_KEY` | `DEEPSEEK_MODEL` defaults to `deepseek-flash`. `DEEPSEEK_BASE_URL` defaults to `https://api.deepseek.com`. |
| [OpenAI](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) | `OPENAI_API_KEY` | `OPENAI_MODEL` defaults to `gpt-5.4-mini`. |
| [Google Gemini](https://ai.google.dev/gemini-api/docs/openai) | `GEMINI_API_KEY` | `GEMINI_MODEL` defaults to `gemini-4-hydrogen`. |
| Custom (OpenAI-compatible) | `AI_COMPATIBLE_BASE_URL`, `AI_COMPATIBLE_MODEL` | Set `AI_COMPATIBLE_API_KEY` if the service requires a bearer key. Use HTTPS for remote endpoints. Loopback URLs such as `http://127.0.0.1:11434/v1` also support HTTP. |

The settings for every provider are in [`.env.example`](.env.example). For a custom provider, use an endpoint that accepts OpenAI-style Chat Completions requests and a model that can return a JSON object when prompted.

The selected provider chooses a report covering donation trends, financial totals, events, inventory, or portal participation. The app runs the corresponding predefined SQL and sends the question and aggregate rows to that same provider for interpretation. The page displays the provider, interpretation, report results, and SQL. Enter questions without names or other personal details. The local analytics builder and CSV export work without an AI provider.

Try “How have donations changed month to month?” or “How many gifts are waiting to ship?”

## Adapt the project

- Update service descriptions and public page templates under `views/`. Event dates and locations entered in the manager workspace appear on the public events page.
- Set `APP_TIME_ZONE` and `APP_CURRENCY` for the organization. The demo uses one currency.
- Review the [data model and deployment scope](docs/architecture.md) before adapting the project to operational records. The supplied app runs on the loopback interface and uses in-memory sessions. Donations are bookkeeping entries, with payment handled separately.

## 中文简介

这是面向养老服务、公益机构和社区服务团队的管理系统参考实现。项目提供捐赠人、员工、供应商和管理者门户，覆盖活动、排班、库存、礼品发放及财务报表。管理者可切换 DeepSeek、OpenAI、Google Gemini 或自定义兼容接口，对预设报表提问，也可以直接使用本地分析工具。

本地体验时，按上方步骤创建空 MySQL 数据库，配置 `.env`，再运行 `npm ci`、`npm run db:setup -- --demo` 和 `npm start`。

## License

MIT. See [LICENSE](LICENSE).
