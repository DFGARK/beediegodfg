// Pantalla LCD 20x4: texto centrado, sin parpadeo (solo reescribe las filas que cambian).
#pragma once
#include <Arduino.h>

namespace Display {
  bool begin();                       // false si no responde en la direccion I2C configurada
  void show(const String& l0, const String& l1 = "", const String& l2 = "", const String& l3 = "");
  String fit(String s);               // ASCII, max 20 columnas
}
