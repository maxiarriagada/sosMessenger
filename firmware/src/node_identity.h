#pragma once

#include <Arduino.h>

void nodeIdentityBegin();
const char *nodeIdentityNodeName();
const char *nodeIdentityVesselName();
bool nodeIdentitySetNames(const char *nodeName, const char *vesselName);
