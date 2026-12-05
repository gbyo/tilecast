---
title: "Preparing Tilecast for post-quantum cryptography"
description: "How Tilecast 1.6 changes encrypted connections, display setup, and the way updates are signed."
publishedAt: 2026-12-05T00:00:00Z
draft: true
category: project-update
---

When you send a presentation to a display, connect to Studio, or install an update, Tilecast depends on cryptography to protect the connection and establish that the software came from the publisher you trust. The algorithms used for much of that work today weren't designed to withstand a sufficiently capable quantum computer.

There isn't one switch we can turn on to replace them. Some of the cryptography lives in Tilecast itself, some in browsers and operating systems, and some in the services that distribute our releases. Tilecast 1.6 makes changes in the areas we can control and prepares for changes in the rest.

## Protecting connections

Native Players now prefer the hybrid X25519MLKEM768 key exchange for HTTPS and secure WebSocket connections. When a compatible server negotiates it, the connection uses both the existing X25519 algorithm and ML-KEM-768, a post-quantum key encapsulation algorithm. This helps protect media transfers, control messages, and update downloads against an attacker who records encrypted traffic now and tries to decrypt it later.

Managed HTTPS uses Caddy, which supports hybrid key exchange as well. Both endpoints must negotiate it; Tilecast can't guarantee it for a third-party proxy, browser, or external media source. Classical TLS remains available for compatible systems, and explicitly configured local HTTP remains unencrypted.

The new phone setup protocol also encrypts the Server address and installation identity with a hybrid ML-KEM-768 and X25519 envelope, replacing the previous P-256 protocol. The envelope uses a draft HPKE suite. Phone setup is in early rollout and we're still qualifying it on physical devices.

## Changing how releases are signed

Tilecast Managed uses ML-DSA-65 for its signed update repository metadata, including the production trust root. The Player release signing key is separate from Managed's keys.

Existing Players only know the previous Ed25519 release key. That is why **1.6.0 is a bridge release**. It is signed with the existing key and carries the new ML-DSA-65 verification key. Coordinated Player releases above that bridge require ML-DSA-65 signatures; they cannot fall back to Ed25519. Tilecast Server verifies the appropriate signature when it imports a release.

Update your existing Edge, Windows, and Android Players to 1.6 and confirm that they return to playback before rolling out a subsequent release. Historical signed releases remain available for recovery. The Android APK and Windows MSIX publisher signatures are separate from Tilecast's update metadata and still follow the operating system's requirements.

## What remains

Hybrid key exchange does not replace the signatures on HTTPS certificates. Public certificate authorities, passkeys, browser identity, OS package signing, and the Sigstore provenance used by our release and package distribution each have their own trust chains. AirPlay, third-party content, tunnels, and other network paths also have their own cryptographic requirements.

We've documented these boundaries in the [cryptographic inventory](https://github.com/gbyo/tilecast/blob/main/docs/cryptographic-inventory.md), including the rollout and qualification work that remains. This release is a step toward post-quantum readiness, not a claim that every Tilecast connection or trust path is already quantum-resistant.
