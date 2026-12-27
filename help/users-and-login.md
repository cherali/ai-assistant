# Users and server login

[← Back to README](../README.md)

Users let several people, or several setups, share one VS Code. A user can also store a password for a chat server that asks for a login.

## What belongs to a user

| Per user | Shared |
|---|---|
| All settings (autocomplete, chat, web search, language rules) | The extension itself and the output log |
| Chat history | Which user is active (global) |
| Recent-code memory (in memory only) | |
| Server password (secret storage) | |

A new user **starts as a copy of your current settings**, but with an empty chat history.

## Managing users

The **User** row at the top of Setup has four buttons:

| Button | What it does |
|---|---|
| **New** | Asks for a name, creates a user and switches to it. |
| **Rename** | Renames the active user. The name is also the **login username**. |
| **Delete** | Deletes the active user, their settings, chat history and password. You can't delete the last user. |
| 🔑 | Sets or removes the password (see below). |

Switching users replaces everything the page shows. Unsaved changes in the previous user are discarded, and a notice tells you. A running chat reply is stopped, and autocomplete reconnects with the new user's settings.

## Server login (password)

Some chat servers sit behind a gateway (a reverse proxy, a company portal) that asks for a login. The extension supports **HTTP Basic authentication** for that.

1. Select the user.
2. Press 🔑 and enter the password. Leave it empty to remove it.
3. Users with a password show 🔑 in the list.

### What is sent

```ts
// added only when the request goes to the chat server's own address.
const token = Buffer.from(`${userName}:${password}`, 'utf8').toString('base64');
const header = { Authorization: `Basic ${token}` };
```

- **Username:** the user's name in the panel. Rename the user if the server expects a different name.
- **Where it goes:** only to the **chat server's origin** (same scheme, host and port). Never to a different server, a search engine or a fetched page.
- **Where it is stored:** VS Code's secret storage. It is not in settings, not in chat history and **never in the JSON config**.

### Use https

Basic authentication sends the password in a readable form. Over plain `http` it can be read on the network. When you set a password and the chat address starts with `http` and isn't local, the panel warns you. Use `https` if you can.

### Not supported

- Bearer tokens
- API-key headers
- Anything other than Basic authentication

If your server needs those, put a gateway in front that accepts Basic authentication.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Chat answers `401` or `403` | Set the password with 🔑. Check the username (the panel name). |
| Login works for chat but not autocomplete | By design, the login is sent to the **chat server** only. Use the same server for both, or put autocomplete on a server without a login. |
| Fetch or Test fails after changing the chat address | Press **Save**. The login is bound to the saved chat address. |
| Lost a password | There is no recovery. Press 🔑 and enter a new one. |

