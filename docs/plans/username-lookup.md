# Username lookup when adding band members

Status: done. All three phases are in this branch.

## Goal

Issue #20. To add someone to a band, a manager has to know their exact username, and
the **Invite someone new** card, which makes a sign-up link for someone without an
account, is easy to mistake for a way to invite an existing account.

The add-member field should suggest accounts as you type, and the invite card should
point out when the person it is for already has an account.

## Decisions (from the user)

| Question | Answer |
|---|---|
| Who can be found | Any account. A band manager types 2+ characters and sees up to 8 matches by username or display name, never email. The site is invite-only, so every account is a vetted person |
| Invite card | Also nudge: say the link is for people without an account, and if its "Who is it for?" text matches an account, offer to add them instead |

Every other place that takes a username already offers a choice: Transfer is a list of
your own bands, and an admin issues resets from the account list.

## Phases

### 1. Server lookup: done

- `searchUsers` (`server/src/auth.ts`): accounts whose username, or a word of whose display name, starts with the query. The exact username comes first, then other username matches, then display-name matches. `%` and `_` are literal. Disabled accounts and the band's current members are left out, since neither can be added. Returns username and display name only.
- `GET /api/bands/:slug/candidates?q=`: managers of that band only (the same 403/404 as every other manager action), so it is a lookup for adding, not a directory. Fewer than 2 characters returns nothing. It has its own rate limit (60 a minute), since it runs as people type.
- Adding still takes the exact username; the lookup only helps find it.

Tested in `api.test.ts`: by username, case-insensitively, and by a later word of the
display name; never by email; members and disabled accounts left out; wildcards literal;
at most 8; members, fans and outsiders refused.

### 2. The dropdown: done

- `components/UserLookup.tsx`: a username field that suggests accounts as you type, built on the WAI-ARIA combobox pattern (`role="combobox"`, a `listbox` popup, `aria-activedescendant`, and a polite live region that announces the number of matches).
  - It asks once typing pauses for 150ms. Each keystroke aborts the previous request, so a slow answer for "mo" never lands after "mor". The earlier list stays up while the next one loads, so it doesn't flicker.
  - Each row shows the username, then the display name, with the typed part in bold.
  - ↑/↓ move, Enter picks the highlighted account, and a second Enter submits. Esc closes the list, and a second Esc clears the field. Click picks.
  - "No account matches" shows when nothing does.
  - It stays a free-text field. Picking only fills in the exact username, which the server checks as before.
- The band page's add field uses it, and is now labelled "Add someone who has an account". `useAccountMatches` is exported for the invite nudge.

Checked in headless Chrome: typing `mor` lists morena, morgan and alex (display name "Alex Morgan"); arrows move the highlight; Enter picks; a second Enter adds; the new member then drops out of the results; and existing members are never offered.

### 3. Invite-card nudge: done

- The card is now titled "Invite someone without an account", with a line saying it makes a sign-up link and that people who already have an account are added above.
- If its "Who is it for?" text matches accounts (the same lookup, up to three), a note under it says "Already have an account? Add them instead of sending a link", with an **Add morgan**-style button for each match. A button fills in the add-member field, focuses it and clears the label. The invite still works if none of them is the right person.
- To make that possible, the add-member field's text is held by `OwnerPage` rather than the form.

Checked in headless Chrome: typing `mor` as the label offers morena, morgan and alex; **Add morgan** fills and focuses the add field. Checked in dark and light, and at 800px (no sideways overflow; the list stays inside the window).

## Skipped (not asked for)

- No lookup outside bands, for admins or anyone else.
- No search by email.

## Risks

- Any band manager can now find out whether an account exists by name. Anyone can start a band, so in effect any signed-in member can. The site is invite-only and only usernames and display names are shown, which are already visible to bandmates. A lookup limited to people you already share a band with was considered, but it couldn't find anyone new to the band's circle.
