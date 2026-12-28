# Momentum Android icon mapping

Native Android icons follow the existing desktop geometry instead of Material Icons.
The 24-unit RoundedIcon master uses 1.7-unit outlines for glyphs larger than 17px,
rounded stroke caps and joins. Native paths use current theme tint. Controls retain
their original touch-target sizes and accessibility labels. The send and latest
icons retain their own original desktop viewports rather than forcing them into
the generic line-icon style.

| Android use | Desktop source / approach |
| --- | --- |
| Search, close, back, add, selected check | RoundedIcon (back mirrors RTL) |
| Project folder collapsed/expanded; new session | RoundedIcon.folder/folderOpen/compose; open fill 8% |
| Desktop device on profile | RoundedIcon.desktop |
| Task activity preview | RoundedIcon.activity |
| Sidebar entry | ProjectMenuIcon (asymmetric three bars) |
| Send | composer-send.css idle send-morph (real desktop arrow geometry, state tint) |
| Return to latest | ChatPanel new-msg-bubble-arrow |
| Home, profile, combined computer/phone, QR scan | Mobile-specific redraw, 24-unit grid, 1.7 outline, rounded joins/caps |
| Permissions | Existing native vectors directly adapted from ComposerControls.PermissionShieldIcon |
| Mlin / About / launcher | Existing genuine Momentum mascot/brand artwork; preserved |
| System notification logo / vendor task island / OS controls | Existing platform assets; not replaced with in-app line glyphs |

Generate: `python android/qa/sync-icons.py`. Verify:
`python android/qa/sync-icons.py --check`. The script extracts the desktop paths
and primitive geometry so desktop shape changes cannot silently diverge.
No third-party icon library or fonts are added; Material icon dependency removed.

Scanner: ZXing's CaptureActivity defaults to sensorLandscape. The app merges
a user-orientation declaration, respecting device rotation settings while
preserving library permission and camera lifecycle handling.
See [ZXing orientation configuration](https://github.com/journeyapps/zxing-android-embedded#changing-the-orientation).
