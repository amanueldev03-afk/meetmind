import {
  AccessToken,
  EgressClient,
  EncodedFileOutput,
  EncodedFileType,
  EncodingOptionsPreset,
  RoomServiceClient,
  S3Upload,
  ServerError,
  WebhookReceiver,
  type WebhookEvent,
} from 'livekit-server-sdk';

export const meetingAccessTokenTtlMs = 10 * 60_000;

function getLiveKitCredentials(): { apiKey: string; apiSecret: string } {
  const apiKey = process.env.LIVEKIT_API_KEY?.trim();
  const apiSecret = process.env.LIVEKIT_API_SECRET?.trim();
  if (!apiKey || !apiSecret) {
    throw new Error('LIVEKIT_API_KEY and LIVEKIT_API_SECRET must be configured.');
  }
  return { apiKey, apiSecret };
}

export async function createMeetingAccessToken(params: {
  roomName: string;
  participantIdentity: string;
  participantName: string;
  isHost: boolean;
}): Promise<string> {
  const { apiKey, apiSecret } = getLiveKitCredentials();
  const accessToken = new AccessToken(apiKey, apiSecret, {
    identity: params.participantIdentity,
    name: params.participantName,
    ttl: `${meetingAccessTokenTtlMs / 60_000}m`,
  });

  accessToken.addGrant({
    roomJoin: true,
    room: params.roomName,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
    roomAdmin: params.isHost,
  });

  return accessToken.toJwt();
}

export async function revokeMeetingAccessTokens(
  roomName: string,
  participantIdentities: string[],
): Promise<void> {
  if (participantIdentities.length === 0) {
    return;
  }

  const livekitUrl = process.env.LIVEKIT_URL?.trim();
  if (!livekitUrl) {
    throw new Error('LIVEKIT_URL must be configured to revoke meeting access tokens.');
  }

  const { apiKey, apiSecret } = getLiveKitCredentials();
  const roomService = new RoomServiceClient(livekitUrl, apiKey, apiSecret);
  if ((await roomService.listRooms([roomName])).length === 0) {
    await roomService.createRoom({ name: roomName });
  }

  const removalErrors: unknown[] = [];
  for (const identity of participantIdentities) {
    try {
      const revokeTokenTs = BigInt(Math.floor(Date.now() / 1000) + 1);
      await roomService.removeParticipant(roomName, identity, { revokeTokenTs });
    } catch (error) {
      removalErrors.push(error);
    }
  }

  if (removalErrors.length > 0) {
    throw new AggregateError(
      removalErrors,
      `Failed to revoke LiveKit access for ${removalErrors.length} participant(s).`,
    );
  }
}

export async function verifyLiveKitWebhook(
  rawBody: string,
  authHeader?: string,
): Promise<WebhookEvent> {
  const { apiKey, apiSecret } = getLiveKitCredentials();
  const receiver = new WebhookReceiver(apiKey, apiSecret);
  return receiver.receive(rawBody, authHeader);
}

export async function deleteLiveKitRoom(roomName: string): Promise<void> {
  const livekitUrl = process.env.LIVEKIT_URL?.trim();
  if (!livekitUrl) {
    throw new Error('LIVEKIT_URL must be configured to end a LiveKit room.');
  }

  const { apiKey, apiSecret } = getLiveKitCredentials();
  try {
    await new RoomServiceClient(livekitUrl, apiKey, apiSecret).deleteRoom(roomName);
  } catch (error) {
    if (
      error instanceof ServerError &&
      error.status === 404 &&
      error.code === 'not_found' &&
      error.message === 'requested room does not exist'
    ) {
      return;
    }
    throw error;
  }
}

export async function startRoomCompositeEgress(
  roomName: string,
  meetingId: string,
): Promise<string | null> {
  const livekitUrl = process.env.LIVEKIT_URL?.trim();
  if (!livekitUrl) {
    return null;
  }

  const bucket =
    process.env.LIVEKIT_EGRESS_S3_BUCKET?.trim() || process.env.AWS_S3_BUCKET?.trim();
  const accessKey =
    process.env.LIVEKIT_EGRESS_S3_ACCESS_KEY?.trim() || process.env.AWS_ACCESS_KEY_ID?.trim();
  const secret =
    process.env.LIVEKIT_EGRESS_S3_SECRET?.trim() || process.env.AWS_SECRET_ACCESS_KEY?.trim();

  if (!bucket || !accessKey || !secret) {
    console.info(
      `LiveKit Egress S3 storage is not configured; skipping server composite egress for meeting ${meetingId} (browser recording fallback remains active).`,
    );
    return null;
  }

  const region =
    process.env.LIVEKIT_EGRESS_S3_REGION?.trim() || process.env.AWS_REGION?.trim() || 'us-east-1';
  const endpoint = process.env.LIVEKIT_EGRESS_S3_ENDPOINT?.trim() || '';
  const { apiKey, apiSecret } = getLiveKitCredentials();
  const egressClient = new EgressClient(livekitUrl, apiKey, apiSecret);

  const fileOutput = new EncodedFileOutput({
    fileType: EncodedFileType.MP4,
    filepath: `meetings/${meetingId}/recording-${Date.now()}.mp4`,
    output: {
      case: 's3',
      value: new S3Upload({
        bucket,
        accessKey,
        secret,
        region,
        endpoint,
        forcePathStyle: Boolean(endpoint),
      }),
    },
  });

  const egressInfo = await egressClient.startRoomCompositeEgress(
    roomName,
    { file: fileOutput },
    {
      layout: 'grid',
      encodingOptions: EncodingOptionsPreset.H264_720P_30,
    },
  );

  return egressInfo.egressId || null;
}

export async function stopLiveKitEgress(egressId: string): Promise<void> {
  const livekitUrl = process.env.LIVEKIT_URL?.trim();
  if (!livekitUrl || !egressId) {
    return;
  }

  const { apiKey, apiSecret } = getLiveKitCredentials();
  const egressClient = new EgressClient(livekitUrl, apiKey, apiSecret);
  try {
    await egressClient.stopEgress(egressId);
  } catch (error) {
    if (error instanceof ServerError && (error.status === 404 || error.status === 412)) {
      return;
    }
    throw error;
  }
}