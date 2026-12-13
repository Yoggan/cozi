# Legacy conversation rendering

The Android 17 emulator (720 x 1600) and Chrome (960 x 980) rendered the conversation screens and shared hook from master (`9e2d274`) and the fix (`1d37b1e`). All four captures used the same local fixture matching the response shape from `08f304c`. It contained two messages and a paid MXN 125.00 transfer between them, with no timeline.

The fixture replaced Convex, session and routing dependencies. The top strip identifies the source revision. A test error boundary displayed the exception thrown during rendering. No live payment or production account was involved.

| Platform | Before                                          | After                                      |
| -------- | ----------------------------------------------- | ------------------------------------------ |
| Android  | ![Android render exception](android-before.png) | ![Android conversation](android-after.png) |
| Web      | ![Chrome render exception](web-before.png)      | ![Chrome conversation](web-after.png)      |
