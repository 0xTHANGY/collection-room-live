# Collection Room

Open the public room to browse photos and stories shared by everyone. Each collector can share their personal room or invite guests to contribute using a QR code. The room starts empty.

## Run locally

Run this command from this directory.

```sh
python3 -m http.server 8000
```

Open [http://localhost:8000/index.html](http://localhost:8000/index.html). If either value in `config.js` is blank, the app runs in local demo mode. It automatically creates a local guest identity on page load or reuses the one already stored in the browser. Photos are compressed and stored as data URLs in localStorage, with a target size of at most 160 KiB per photo. Open a second tab with the same protocol, host, and port to see uploads sync automatically. The tabs share the same guest identity. An incognito window has its own demo data. The QR code library loads from a CDN, so generating a QR code requires an internet connection.

## Connect Supabase in five minutes at the event

1. Create a project in the Supabase Dashboard. Open **SQL Editor** and run the entire [schema.sql](./schema.sql) script. You can rerun it against the same schema.
2. In the project’s **Connect** or **Settings → API Keys** section, find the Project URL and the public publishable key (older projects can also use the `anon` key). Enter them as `SUPABASE_URL` and `SUPABASE_ANON_KEY` in [config.js](./config.js). Anyone who visits the site can read this file, so use only a public key.
3. In the project’s **Authentication** settings, enable **Anonymous Sign-Ins**. [Supabase anonymous authentication](https://supabase.com/docs/guides/auth/auth-anonymous)
4. Refresh the page. The app reuses an existing Supabase session or creates an anonymous session in the background. For live QR codes, open the app at an HTTPS URL that phones can reach.
5. Publish a photo you have permission to share publicly. In a second browser, check that the public room updates automatically. Once published, the photo and its content are publicly accessible. Clearing browser data removes access to that browser’s anonymous identity.

This repository provides deployment instructions only. To deploy, use the directory containing these six files as the static site root on Surge, Netlify Drop, or Vercel. Choose a static site and leave the build command blank.

## Room links

| URL | Content |
| --- | --- |
| `index.html#/` | Items uploaded by anyone |
| `index.html#/room/<user_id>` | Items uploaded by this room’s owner, filtered by `user_id` |
| `index.html#/room/<room_owner_id>/contributions` | All items contributed to this room, filtered by `room_owner_id` |
| `index.html#/share/<room_owner_id>` | Copy both browsing links and generate a QR code for room contributions |
| `index.html#/qr/<room_owner_id>` | Open the upload form for the specified room, then open its exhibit after publishing |

`user_id` always identifies the uploader, and `room_owner_id` identifies the room that holds the item. Room IDs must match existing Auth users. Guests who follow the upload link or scan the QR code can participate directly, with no need to set up room membership or an invitation list. Through the API, uploaders can edit the names and stories of their own items or delete their own records. Room owners can also manage only the records they uploaded. `collection-photos` is a public bucket that accepts JPG, PNG, and WebP images up to 5 MiB each. The browser compresses photos to at most 1200 pixels on the longest side.

## Verify RLS with a second account

These checks apply to a connected Supabase project. The local demo uses browser storage.

1. In browser A, open the app and upload an item labeled “Example.” Record the item UUID. In the browser’s developer tools, find `id` in the POST request body for `rest/v1/items` in the Network panel. Also record A’s user UUID and `image_path`.
2. Open the same project page in a second browser or incognito window B. The app starts a separate anonymous session automatically. Check that A’s item is visible in the Public Room, then contribute through A’s QR code link. Confirm that B’s record uses B’s `user_id` and A’s `room_owner_id`, and appears in A’s Room Exhibit.
3. Run the code below in B’s console, replacing `<item UUID from A>` with the value from step 1. B’s Supabase request should return an error or zero rows. Refresh A’s room to confirm the name stayed the same. You can retry with B’s own item UUID and expect one row.

```js
const { SUPABASE_URL, SUPABASE_ANON_KEY } = await import('./config.js');
const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
const db = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const aItem = '<item UUID from A>';
const { data, error } = await db.from('items')
  .update({ name: 'Example: RLS test' })
  .eq('id', aItem)
  .select('id');
console.log({ data, error });
```

4. In B, you can also test `.delete()` with the same `.eq('id', aItem).select('id')` and expect zero rows or an error. If B tries to insert a record with A’s user UUID as `user_id` or upload a photo to A’s object prefix, the request should be denied. Run these tests in a browser session because the SQL Editor’s admin role bypasses RLS.

## Starter app scope

- The app UI supports uploading and browsing. Editing and deleting are tested through the Supabase API.
- Uploading a photo and writing its record are separate requests. The page retains the unfinished submission and its ID so you can retry. If you close the page or change the draft partway through, an administrator may need to clean up uploaded photos. Deleting a record through the API also requires removing its photo separately.
- Source photos can be JPG, PNG, or WebP as long as the browser can decode them. On phones, you can convert HEIC photos to JPG first.
- To try contributions across devices, each device needs access to the same site and Supabase project. In local demo mode, photos are shared only within the current browser’s storage.
