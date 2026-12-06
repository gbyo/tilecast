---
title: "Preparing Tilecast for post-quantum cryptography"
description: "How Tilecast 1.6 changes encrypted connections, display setup, and the way updates are signed."
publishedAt: 2026-12-06T00:00:00Z
category: project-update
edition: "Tilecast 1.6"
topics: ["security", "players", "updates"]
cover:
  image: "../../assets/news/preparing-for-post-quantum-cryptography.webp"
  alt: "Abstract artwork: nested slanted tiles in blue, pale blue and cream around a small mint centre."
---

Tilecast 1.6 adds post-quantum cryptography to supported connections, phone setup, and Managed update signing. If you already run Edge, Windows, or Android Players, update them to 1.6 and confirm playback before installing a later release.

## Protecting connections

Native Players now prefer the hybrid X25519MLKEM768 key exchange for HTTPS and secure WebSocket connections. When a compatible server negotiates it, the connection uses both the existing X25519 algorithm and ML-KEM-768, a post-quantum key encapsulation algorithm. This helps protect media transfers, control messages, and update downloads against an attacker who records encrypted traffic now and tries to decrypt it later.

Managed HTTPS uses Caddy, which supports hybrid key exchange. Both ends of the connection need to support it. Existing TLS still works, and local HTTP remains unencrypted.

Phone setup uses ML-KEM-768 and X25519 to encrypt the Server address and installation identity. The protocol uses a draft HPKE suite.

## Changing how releases are signed

Tilecast Managed uses ML-DSA-65 for its signed update repository metadata, including the production trust root. The Player release signing key is separate from Managed's keys.

Version 1.6.0 is signed with the Ed25519 key your Players already recognize. It gives them the ML-DSA-65 key they need to verify later coordinated Player releases. Tilecast Server checks the signature when it imports a release.

Older signed releases remain available for recovery. Android APK and Windows MSIX signatures still follow each operating system's requirements.

## Other trust chains

HTTPS certificates still use their own signatures.

Our [cryptographic inventory](https://github.com/gbyo/tilecast/blob/main/docs/cryptographic-inventory.md) tracks the algorithms, trust chains, and rollout status across Tilecast.
