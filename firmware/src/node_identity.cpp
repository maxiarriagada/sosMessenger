#include "node_identity.h"

#include <Preferences.h>
#include <ctype.h>
#include <string.h>

#include "config.h"

namespace {

const char *kNamespace = "lm";
const char *kNodeNameKey = "node_name";
const char *kVesselNameKey = "vessel_name";

char g_nodeName[LM_NODE_NAME_MAX + 1] = {0};
char g_vesselName[LM_VESSEL_NAME_MAX + 1] = {0};

void sanitizeName(const char *input, char *output, size_t outputSize) {
  if (output == nullptr || outputSize == 0) {
    return;
  }
  output[0] = '\0';
  if (input == nullptr) {
    return;
  }

  const char *start = input;
  while (*start != '\0' && isspace((unsigned char)*start)) {
    start++;
  }
  const char *end = input + strlen(input);
  while (end > start && isspace((unsigned char)end[-1])) {
    end--;
  }

  size_t length = (size_t)(end - start);
  const size_t maxBytes = outputSize - 1;
  if (length > maxBytes) {
    length = maxBytes;
    while (length > 0 &&
           (((unsigned char)start[length] & 0xC0) == 0x80)) {
      length--;
    }
  }

  memcpy(output, start, length);
  output[length] = '\0';
}

void copyName(char *output, size_t outputSize, const char *input) {
  sanitizeName(input, output, outputSize);
}

} // namespace

void nodeIdentityBegin() {
  Preferences prefs;
  if (!prefs.begin(kNamespace, true)) {
    Serial.println("[identity] NVS read open failed");
    return;
  }

  String nodeName = prefs.getString(kNodeNameKey, "");
  String vesselName = prefs.getString(kVesselNameKey, "");
  prefs.end();

  copyName(g_nodeName, sizeof(g_nodeName), nodeName.c_str());
  copyName(g_vesselName, sizeof(g_vesselName), vesselName.c_str());
  Serial.printf("[identity] node=\"%s\" vessel=\"%s\"\n", g_nodeName,
                g_vesselName);
}

const char *nodeIdentityNodeName() { return g_nodeName; }

const char *nodeIdentityVesselName() { return g_vesselName; }

bool nodeIdentitySetNames(const char *nodeName, const char *vesselName) {
  char nextNodeName[LM_NODE_NAME_MAX + 1] = {0};
  char nextVesselName[LM_VESSEL_NAME_MAX + 1] = {0};
  sanitizeName(nodeName, nextNodeName, sizeof(nextNodeName));
  sanitizeName(vesselName, nextVesselName, sizeof(nextVesselName));

  if (strcmp(nextNodeName, g_nodeName) == 0 &&
      strcmp(nextVesselName, g_vesselName) == 0) {
    return false;
  }

  Preferences prefs;
  if (!prefs.begin(kNamespace, false)) {
    Serial.println("[identity] NVS write open failed");
    return false;
  }

  if (nextNodeName[0] != '\0') {
    prefs.putString(kNodeNameKey, nextNodeName);
  } else {
    prefs.remove(kNodeNameKey);
  }
  if (nextVesselName[0] != '\0') {
    prefs.putString(kVesselNameKey, nextVesselName);
  } else {
    prefs.remove(kVesselNameKey);
  }
  prefs.end();

  strncpy(g_nodeName, nextNodeName, sizeof(g_nodeName) - 1);
  g_nodeName[sizeof(g_nodeName) - 1] = '\0';
  strncpy(g_vesselName, nextVesselName, sizeof(g_vesselName) - 1);
  g_vesselName[sizeof(g_vesselName) - 1] = '\0';

  Serial.printf("[identity] saved node=\"%s\" vessel=\"%s\"\n", g_nodeName,
                g_vesselName);
  return true;
}
