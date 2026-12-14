# Profile and bank settings

Inspect your identity and receiving account without editing bank data.

## Sub-features

Profile, editing, account choice, appearance and CLABE and holder fields.

## How to get to it (user POV)

From Inicio use Perfil on web or Perfil y cuentas on Android. Web also opens the bank screen via Cuenta on Inicio or Cuenta para recibir in Perfil.

## Driving it with Playwright and the Android suite

Run the Android suite’s `Perfil muestra` journey. Verify `profile-handle` shows `@ana_prueba`, Editar perfil opens the editor with Ana Prueba, Cuentas selects Ana, and Apariencia y temas shows the seeded accent. In Agregar cuenta bancaria require CLABE de 18 dígitos and Nombre del titular. In Chromium open the Perfil link and check Tu nombre. Follow both account links separately and require Cuenta bancaria at `/accounts`. For each, verify CLABE de 18 dígitos and Nombre de la persona titular. New links accept only CLABE, so there should be no Tipo de cuenta picker. Leave both inputs empty.

## Gotchas

Use the original account and appearance settings. An altered accent fails the default Android assertion. Never enter real bank details or save a profile change.
