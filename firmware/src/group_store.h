#pragma once

#include <Arduino.h>

#include "config.h"

#define LM_GROUP_STATUS_INVITED 1
#define LM_GROUP_STATUS_ACCEPTED 2
#define LM_GROUP_STATUS_REJECTED 3

struct GroupMemberRecord {
  char nodeId[LM_NODE_ID_MAX + 1];
  uint8_t status;
};

struct GroupRecord {
  char id[LM_GROUP_ID_MAX + 1];
  char name[LM_GROUP_NAME_MAX + 1];
  char ownerNodeId[LM_NODE_ID_MAX + 1];
  uint8_t memberCount;
  uint8_t flags;
  GroupMemberRecord members[LM_GROUP_MEMBERS_MAX];
};

struct GroupInvitationRecord {
  char groupId[LM_GROUP_ID_MAX + 1];
  char groupName[LM_GROUP_NAME_MAX + 1];
  char ownerNodeId[LM_NODE_ID_MAX + 1];
};

void groupStoreBegin();
void groupStoreClear();
bool groupStoreReplace(const GroupRecord *groups, size_t groupCount,
                       const GroupInvitationRecord *invitations,
                       size_t invitationCount);
size_t groupStoreCount();
size_t groupStoreInvitationCount();
bool groupStoreCopyGroup(size_t index, GroupRecord &out);
bool groupStoreCopyInvitation(size_t index, GroupInvitationRecord &out);
