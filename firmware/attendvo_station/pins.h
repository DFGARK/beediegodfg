// Conexiones fisicas definitivas (NodeMCU ESP-32S V1.1 de 38 pines). No cambiar sin consultar.
#pragma once

// PN532 por SPI de hardware (Elechouse V3: SW1 OFF, SW2 ON)
#define PN532_SCK   18
#define PN532_MISO  19
#define PN532_MOSI  23
#define PN532_SS    5

// LCD 20x4 I2C a traves del conversor BSS138 (LV1=GPIO21, LV2=GPIO22)
#define I2C_SDA     21
#define I2C_SCL     22
#define I2C_FREQ_HZ 100000

// Buzzer activo de 3 pines (S/IN)
#define BUZZER_PIN  27
