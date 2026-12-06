---
title: "Signing in with passkeys"
description: "Passkeys, authenticator apps and recovery codes for Tilecast Studio."
publishedAt: 2026-07-27
historical: true
category: announcement
topics: ["security", "sign-in"]
cover:
  image: "../../assets/news/signing-in-with-passkeys.webp"
  alt: "Abstract artwork: a large cobalt tile with a small yellow tile fitted against its right edge, darkening where they overlap."
---

A Studio password controls what every screen in a building shows. If it's reused or guessed, someone else can change that.

Studio accounts can now add a second factor. You can set up an authenticator app, a passkey, or both. A passkey signs you in with the device you already unlock with a fingerprint, face or PIN, without typing a username or password, and it counts as a second factor on its own. When you set up a factor, Tilecast also gives you ten single-use recovery codes for the day your phone goes missing.

On an account with a factor, a correct password no longer opens a session. It starts a challenge that lasts ten minutes and works once. Tilecast sets no cookie until you complete it. Authenticator codes can't be replayed: after Tilecast accepts a code, it refuses that code and any older one.

You can require a second factor under **Settings** > **Sign-in security**, for nobody, for administrators or for everyone. A covered account that hasn't set one up can still sign in, and must add a factor before it can do anything else. A policy change can't lock an installation out of itself.

Removing a factor requires the account password, so a session left open on a shared computer can't weaken sign-in on its own. If someone is locked out, an Owner or Administrator can clear their factors from **Settings** > **Users**.

Passkeys need HTTPS and a domain name. An installation reached over plain HTTP or by IP address can still use an authenticator app.

[Read about sign-in security](/administration/sign-in-security/)
