# Website Forms API

Used by the forms on https://ineedprayer.world. Saved in MongoDB, then emailed over SMTP.

## Public

Each visitor can send 8 forms in 10 minutes. After that the answer is `429`.
Every answer has the shape `{ "success": boolean, "message": string }`.

### `POST /api/website/contact`

```json
{
  "firstName": "Mary",
  "lastName": "Lee",
  "email": "mary@visitor.org",
  "subject": "Media and Press",
  "message": "Hello"
}
```

Saves the message, emails the team with the visitor as Reply-To, and emails the visitor a confirmation.

| Subject | Goes to |
|---|---|
| General Questions | contact@ineedprayer.world |
| Church and Community Interest | churches@ineedprayer.world |
| Media and Press | press@ineedprayer.world |
| Partnership and Collaboration | partners@ineedprayer.world |
| Support and Feedback, Report a Concern | support@ineedprayer.world |

### `POST /api/website/newsletter`

```json
{ "email": "mary@visitor.org", "source": "SubscribeBanner" }
```

Saves the address once and emails one confirmation. Signing up again sends nothing.

Both forms accept a hidden `company` field. When it is filled in, the sender is a bot: nothing is saved or sent.

## Admin (Bearer admin token)

- `GET /api/admin/website/contacts?page=1&limit=20&search=`
- `GET /api/admin/website/subscribers?page=1&limit=20&search=`
- `DELETE /api/admin/website/subscribers/:id`

## Server settings

```
SMTP_HOST=smtp.hostinger.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=no-reply@ineedprayer.world
SMTP_PASS=            # password of that mailbox; set it in hPanel only
MAIL_FROM_EMAIL=no-reply@ineedprayer.world
MAIL_FROM_NAME=I Need Prayer
SUPPORT_EMAIL=support@ineedprayer.world
```

If `ALLOWED_ORIGINS` is set, it must include `https://ineedprayer.world`.
Without the SMTP settings the forms still save, but no email goes out.
