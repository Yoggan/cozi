# Negative amounts on Android

Both builds ran on the same Android 17 emulator at 720 × 1600 with shared test data in a local Convex deployment and Pey in mock mode. The baseline was `1f11cb5` and the fixed build was `2824e54`.

| Flow                             | Input                | Before                                                                 | After                                                                     |
| -------------------------------- | -------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Send                             | `-10.00`             | [Enables Continue with a positive amount](send-before.png)             | [Preserves the sign and disables Continue](send-after.png)                |
| Request                          | `-10.00`             | [Allows a positive request](request-before.png)                        | [Blocks request creation](request-after.png)                              |
| Catalog price                    | `-1.00`              | [Saves a price of $1.00](catalog-before.png)                           | [Shows a validation error](catalog-after.png)                             |
| Order tip                        | `-5.00`              | [Adds $5.00 to the order total](tip-before.png)                        | [Blocks order creation](tip-after.png)                                    |
| Correct a request total          | `-40.00`             | [Enables Save](correction-before.png)                                  | [Disables Save](correction-after.png)                                     |
| Split a request by exact amounts | `-25.00` and `25.00` | [Counts both shares toward the $50.00 total](request-split-before.png) | [Excludes the invalid share and blocks creation](request-split-after.png) |
| Split an order with a contact    | `-25.00`             | [Enables Create split](contact-split-before.png)                       | [Flags the amount and blocks creation](contact-split-after.png)           |
