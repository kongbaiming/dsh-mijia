# Third-party software

`dsh-mijia` uses [mijiaAPI](https://github.com/Do1e/mijia-api) 5.0.0 for the
Xiaomi Cloud protocol and Python QR/token handling. mijiaAPI is licensed under
GPL-3.0-or-later; its license text is included in
`licenses/mijiaAPI-LICENSE.txt`. The Python runtime installed from
`requirements.txt` also contains the transitive dependencies of mijiaAPI.

`dsh-mijia` itself is licensed under GPL-3.0-or-later (see `LICENSE`).

## Important notes

- mijiaAPI and this plugin are unofficial and are not affiliated with or
  endorsed by Xiaomi or Mijia.
- The Xiaomi Cloud interface used here can change without notice. Features,
  device support and sign-in availability can therefore break.
- Never share the `.dsh/mijia` runtime state, your DSH profile directory, a
  QR login page URL, or the credential record with anyone else.
