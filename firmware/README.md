# Firmware de la estación ATTENDVO

Mismo firmware para las 3 estaciones. Solo cambia `config.h`.
Ubicación: `firmware/attendvo_station/` (abrir `attendvo_station.ino` en Arduino IDE).

> **Estado de pruebas:** el código NO se pudo compilar ni probar en hardware desde el entorno donde se escribió
> (no hay toolchain ESP32 ni acceso a las estaciones). La lógica del servidor sí tiene pruebas automáticas.
> Ver «Pruebas físicas» al final.

## Hardware y conexiones (definitivas)

| PN532 (SPI hardware, SW1 OFF / SW2 ON) | ESP32 |
|---|---|
| VCC / GND | 3V3 / GND |
| SCK / MISO / MOSI / SS | GPIO 18 / 19 / 23 / 5 |

| Conversor BSS138 | Conexión |
|---|---|
| LV / HV / GND | 3V3 / 5V / GND |
| LV1 / LV2 | GPIO 21 (SDA) / GPIO 22 (SCL) |
| HV1 / HV2 | SDA / SCL de la LCD |

LCD 20x4 I2C `0x27` (VCC a 5V, 100 kHz). Buzzer activo: S → GPIO 27, VCC → 3V3, GND.
Los pines están en `pins.h`; no se cambian sin consultar.

## Arduino IDE

1. Instalar «esp32 by Espressif Systems» (Boards Manager). Placa: **ESP32 Dev Module** (o *NodeMCU-32S*).
2. Bibliotecas (Library Manager). Versiones con las que se escribió; si compilas con otras, anótalo:

| Biblioteca | Versión recomendada |
|---|---|
| Adafruit PN532 | 1.3.x |
| Adafruit BusIO | 1.14 o superior |
| LiquidCrystal I2C (Frank de Brabander) | 1.1.x |
| ArduinoJson (Benoit Blanchon) | **7.x** (usa `JsonDocument`) |
| SPI, Wire, WiFi, HTTPClient, WiFiClientSecure, LittleFS, Preferences | incluidas en el core ESP32 |

3. Partition Scheme: la predeterminada (incluye LittleFS).
4. Copiar `config.example.h` como `config.h` y completar los datos de **esa** estación.
5. Compilar, cargar y abrir el Monitor Serie a 115200. Enviar `S` muestra el estado.

## Configurar cada estación (`config.h`)

| Valor | De dónde sale |
|---|---|
| `STATION_ID` | Distinto en cada estación; debe ser el **ID** del lector creado en la web (Lectores). |
| `STATION_KEY` | Web > Lectores > **Generar credencial** (se muestra una sola vez). Una por estación. |
| `WIFI_SSID` / `WIFI_PASSWORD` | La red del colegio. |
| `API_HOST` | Host del backend en Render (sin `https://`). |
| `ROOT_CA` | Certificado raíz de la cadena del servidor (abajo). |

`config.h` está en `.gitignore`: **nunca** lo subas. No se guarda ninguna clave de Supabase en el ESP32.

### TLS (HTTPS validado)
Se valida el certificado del servidor; no se usa `setInsecure()`. Para obtener la raíz:

```
openssl s_client -showcerts -connect TU-BACKEND.onrender.com:443 < /dev/null
```
Copia el **último** certificado de la cadena (o el emisor raíz que corresponda, p. ej. «ISRG Root X1» / «GTS Root R1») en `ROOT_CA`.
Si cambian de proveedor de certificados y la estación muestra «ERROR DE CONEXION» con `[TLS]` en el serial, hay que actualizarlo.
`TLS_INSECURE_TEST 1` existe solo para pruebas de banco; no dejar en producción.

## Cómo funciona

- Tarjeta → UID en HEX mayúsculas (4, 7 o 10 bytes) → `eventId` único (`estacion-arranque-secuencia`) → `POST /attendance/register`.
- La pantalla confirma **solo** cuando el servidor aceptó el registro.
- Resultados del servidor (`result`): `attendance_registered`, `late_arrival`, `attendance_duplicate`, `non_school_day`, `unknown_card`, `card_blocked`, `inactive_student`, `link_detected`, `time_review`.
- Errores distintos: sin WiFi, DNS, TLS, timeout, servidor caído, 429/5xx, credencial. Solo los **reintentables** se guardan en la cola; una tarjeta desconocida o bloqueada **no** se trata como falta de conexión.
- Cola offline: `/queue.log` en LittleFS (hasta 3000 eventos). Si no hay espacio, la pantalla dice «MEMORIA LLENA / NO SE GUARDO». Se sincroniza sola al volver Internet; el servidor reconoce el `eventId` y no duplica. Los eventos que el servidor rechaza de forma definitiva van a `/incidents.log`.
- Hora: NTP, Guatemala UTC-6. Si hay hora NTP, cada lectura lleva su hora real (`timeQuality: "NTP"`), aunque se envíe horas después.
- Arranque **sin** Internet (firmware `attendvo_estacion` 2.1.0 y `attendvo_estacion_20x4` 2.4): la lectura guarda el segundo desde el arranque. Cuando llega la hora NTP en ese mismo arranque, se calcula la hora real (ahora − tiempo transcurrido) y se envía como `NTP_ESTIMATED`. Al volver la conexión la estación espera hasta 5 min a la hora NTP antes de enviar esas lecturas.
- Solo si la estación se **reinicia** (corte de luz) antes de tener hora NTP no hay forma de saber la hora: se envía `UNSYNCED` y el servidor la deja en `time_review` (no inventa hora de ingreso). Para cubrir también ese caso haría falta un módulo RTC con batería (DS3231).
- Si la red del colegio bloquea NTP (UDP 123), la estación nunca tiene hora: revisar el monitor serie (`S` → hora).
- Heartbeat cada 10 s (2 s en modo vinculación): alimenta el estado «En línea» de la web y recibe la orden de vinculación.
- Una tarjeta que sigue sobre el lector no se registra otra vez (re-armado tras 1 s sin lectura). El servidor además evita duplicados por día.

## Actualizar el firmware
Cargar el nuevo `.ino`. La cola está en LittleFS, una partición distinta al programa: **no se borra** al actualizar. No uses «Erase All Flash» si hay pendientes.
Si algún día cambia el formato de `queue.log`, el cambio se documenta aquí con su migración. (No existía firmware previo en el repositorio, así que no hay formato anterior que migrar.)

## Recuperación
- Pantalla «ERROR LECTOR RFID»: revisar SW1 OFF / SW2 ON, cables SPI y 3V3. El firmware reintenta solo cada 30 s.
- «ERROR DE ESTACION»: credencial inválida/revocada o estación desactivada. Generar una nueva en la web y actualizar `config.h`. Los eventos quedan guardados.
- Sin pantalla: sigue funcionando con buzzer y serial.
- Cola dañada: enviar `S`; si hay problema, borrar `/queue.log` con un sketch de LittleFS (solo si ya se verificó que no hay pendientes importantes).

## Pruebas físicas que debes hacer tú
Marcadas ☐ porque no se ejecutaron: PN532 y firmware 1.6; SAMConfig; LCD 0x27; buzzer (patrones y polaridad `BUZZER_ACTIVE_HIGH`);
tarjeta registrada / desconocida / bloqueada / estudiante inactivo / duplicada; UID de 4 y 7 bytes; 10 tarjetas seguidas (anotar tiempo);
apagar el router y escanear (debe decir «Guardado en local»); reconectar (debe sincronizar y bajar «Pendientes»); apagar el servidor;
reiniciar con pendientes; vincular una tarjeta desde la web; tres estaciones a la vez; revocar una credencial y ver el rechazo.
