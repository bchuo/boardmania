# Boardmania

A mobile-friendly website for keeping score of game night. Start a group, share its link with friends, and log games. Tap the pencil next to the group’s name to change it.

- **Who's winning:** every player has a playing piece, and each win moves it one space along the track, with current and best streaks next to it. Count wins from all time, this year, this month, or dates you pick (inclusive). To start fresh every three months, six months or year, choose “seasons” from the same menu: the race then opens on this season, with earlier ones a tap away. Whoever has the most wins when a season ends gets a trophy next to their name, as long as it had five games or more. Names match in any case; players with the same wins are ordered by games played and then name.
- **Log a game:** three questions, mostly taps. What did you play, who played, and who won. Past games are suggested as you type, so one game doesn’t end up under two names. A game can end in a tie, a win for a team, a win or loss for the whole table, or with nobody winning, and scores, a note about what happened and up to six photos are optional. If you add scores, the winner needs the highest one, or the lowest in games like golf: say so once and it’s remembered for that game. With everyone’s scores, it works out who came 2nd, 3rd and so on. A tie or a team win counts as a win for everyone who won, and nobody else gets one for coming 2nd. Then it says the biggest thing the win changed, like whose streak it ended or who lost the title.
- **Games:** everything you’ve played or added because you’d like to, and who holds the title in each: the last to win it, shared after a tie. Solo and team games don’t count. Add a game with its types, whether the most or the fewest points win, and who owns a copy, so you know who to ask to bring it, and change any of it later under **Edit**. A new name reaches every play of it. Give a game up to five stars and see what everyone else gave it. Types are things like party or engine building: see the race and game nights for one type or one game only.
- **Players:** add friends before their first game, so they’re ready to pick when you log one. Tap anyone to see how they do, with a spider web of how often they win each type of game and a graph of how they do in one game over time. Choose their piece’s color and shape, rename them in every game at once, or merge two entries that are the same person.
- **Rivals:** compare two players, or see how often everyone beats everyone else. Follows the same period, type and game as the race.
- **Pick a game:** tap who’s here to get the games they own, add or take off any, and the die chooses one. Or let everyone vote from their own phone: each game gets a Want, OK or Pass, and nobody sees how it’s going before they’ve voted. Most Wants wins, fewer Passes breaks a tie, and the die settles the rest. The vote is gone the next morning. Logging the game starts with the same people.
- **Recap:** a few awards for any period, like most improved and biggest rivalry, to send to your friends. After a game night it opens on tonight: who won, what you played and which titles changed hands. An evening lasts until 5 in the morning.
- **Game nights:** every game by date. Tap one to see who played, its photos and who logged or changed it, to write or edit what happened, to change anything else about it, or to remove it.

## Run locally

Requires Node.js 22.19 or newer.

```sh
npm install
npm start
```

Open http://localhost:3000. Records you make here stay in `.wrangler` on your computer, separate from the live app. Run the checks with `npm test`.

## How it runs

Boardmania is a [Cloudflare Worker](https://developers.cloudflare.com/workers/) (`server.js`) with a [D1](https://developers.cloudflare.com/d1/) database, and both fit Cloudflare's free plan. Cloudflare serves the page itself from `public`. Tables are created by the files in `migrations`: to change one, add a new file and leave the old ones as they are.

Photos are in the database too. The page makes each one smaller before sending it, which also leaves out where it was taken. New photos are refused once the database reaches 400 MB of the free plan's 500, so there's always room to log games.

There are no accounts. A group has two links: **anyone with the play-along link can view, add, change, or delete its records**, so share it only with people you trust, and the just-watch link can only view. Both show the photos. If the play-along link leaks, anyone who still has it can replace it under **Invite friends**. A phone asks once who it belongs to and trusts the answer, so “logged by” is a help, not proof. Each browser remembers the groups it has opened and lists them on the start page. If nobody has the link any more, the group can’t be opened.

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

To keep a copy for longer, run `npx wrangler d1 export boardmania --remote --output=backup.sql`. Keep the file private: it contains the links to every group, and their photos. Photos make some lines longer than the 100 KB that D1 accepts in one statement, so a file with photos can't be loaded back into D1 as it is. The 7-day history has no such limit.

## Fonts

Lilita One and Nunito are served from `public/fonts` under the SIL Open Font License; the license texts are next to the files.
