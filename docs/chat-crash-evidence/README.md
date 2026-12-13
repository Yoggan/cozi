# Legacy conversation rendering

Chrome at 960 x 980 pixels rendered the web conversation route and shared hook from master (`9e2d274`) and the fix (`1d37b1e`). Both used a local fixture matching the response shape from `08f304c`. It contained two messages and a paid MXN 125.00 transfer between them, with no timeline.

The fixture replaced Convex, session and routing dependencies. The top strip identifies the source revision. A test error boundary displayed the exception thrown during rendering. No live payment or production account was involved.

| Before                              | After                                        |
| ----------------------------------- | -------------------------------------------- |
| ![Render exception](web-before.png) | ![Chronological conversation](web-after.png) |
