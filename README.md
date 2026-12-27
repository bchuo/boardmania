# Boardmania

A mobile-friendly website for keeping score of game night. Start a group, share its link with friends, and log games.

- **Who's winning:** every player has a playing piece, and each win moves it one space along the track. Count wins from all time, this year, this month, or dates you pick (inclusive). Names match in any case; players with the same wins are ordered by games played and then name.
- **Log a game:** three questions, mostly taps. What did you play, who played, and who won. A game can end in a tie, a win or loss for the whole table, or with nobody winning, and scores are optional. A tie or a team win counts as a win for everyone who won.
- **Players:** everyone who has played. Rename someone in every game at once, or merge two entries that are the same person.
- **Game nights:** every game by date. Tap one to see who played, to change it, or to remove it.

## Run locally

Requires Node.js 22.19 or newer.

```sh
npm install
npm start
```

Open http://localhost:3000. Records you make here stay in `.wrangler` on your computer, separate from the live app. Run the checks with `npm test`.

## How it runs

Boardmania is a [Cloudflare Worker](https://developers.cloudflare.com/workers/) (`server.js`) with a [D1](https://developers.cloudflare.com/d1/) database, and both fit Cloudflare's free plan. Cloudflare serves the page itself from `public`. Tables are created by the files in `migrations`: to change one, add a new file and leave the old ones as they are.

There are no accounts: **anyone with a group link can view, add, change, or delete its records**, so share it only with people you trust. Each browser remembers the groups it has opened and lists them on the start page. If nobody has the link any more, the group can’t be opened.

## Put it online

The live app runs on Lyndon's Cloudflare account. Every merge to `main` runs the tests and then puts the new version online, through `.github/workflows/deploy.yml`. If a test fails, the live app stays as it was.

That needs two secrets in this repository, under **Settings > Secrets and variables > Actions**:

- `CLOUDFLARE_API_TOKEN`: a Cloudflare API token for that account only, with the **Workers Scripts: Edit** and **D1: Edit** permissions.
- `CLOUDFLARE_ACCOUNT_ID`: the account's ID.

To put a version online by hand, sign in to that account once with `npx wrangler login`, then run this from an up-to-date `main`:

```sh
npm run deploy
```

It updates the tables, then the app. To run a separate copy on another account, create a database with `npx wrangler d1 create boardmania` and put its `database_id` in `wrangler.jsonc`. The ID isn't a secret.

### Backups

Cloudflare keeps the database's full history for the last 7 days on the free plan, with nothing to turn on. To put every group back to how it was at a given time:

```sh
npx wrangler d1 time-travel restore boardmania --timestamp="2027-01-31T20:00:00Z"
```

Anything logged after that time is lost, but the command prints a bookmark you can restore to if you change your mind.

To keep a copy for longer, run `npx wrangler d1 export boardmania --remote --output=backup.sql`. Keep the file private: it contains the links to every group.

## Fonts

Lilita One and Nunito are served from `public/fonts` under the SIL Open Font License; the license texts are next to the files.
