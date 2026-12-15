# Voidless Focus shortcuts

`Voidless Focus On.shortcut` and `Voidless Focus Off.shortcut` are the macOS shortcuts the
Focus window adds (`focus.rs` embeds them): each is one action, Set Focus → Do Not Disturb
on (until turned off) / off. The `.plist` files are what they're made from.

Two shortcuts, not one with an "If" on its input: on macOS 26 a hand-made If came out
empty (its stored form changed and isn't documented), and the shortcut failed.

To change one: edit its plist, then on a Mac signed in to iCloud

```bash
plutil -convert binary1 -o /tmp/vf.shortcut voidless-focus-on.plist
shortcuts sign --mode anyone --input /tmp/vf.shortcut --output "Voidless Focus On.shortcut"
```

`--mode anyone` makes it open on any Mac (the default mode only on the signer's contacts').
