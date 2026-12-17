import { cloudinary, getCloudinaryConfig } from '../config/cloudinary.js';

export type CloudinaryResourceType = 'image' | 'video' | 'raw';

export class CloudinaryConfigurationError extends Error {
  constructor(missingVariables: string[]) {
    super(`Missing Cloudinary environment variables: ${missingVariables.join(', ')}.`);
    this.name = 'CloudinaryConfigurationError';
  }
}

function requireCloudinaryConfig() {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();
  const missingVariables = [
    !cloudName && 'CLOUDINARY_CLOUD_NAME',
    !apiKey && 'CLOUDINARY_API_KEY',
    !apiSecret && 'CLOUDINARY_API_SECRET',
  ].filter((variable): variable is string => Boolean(variable));

  if (!cloudName || !apiKey || !apiSecret) {
    throw new CloudinaryConfigurationError(missingVariables);
  }

  cloudinary.config({
    cloud_name: cloudName,
    api_key: apiKey,
    api_secret: apiSecret,
    secure: true,
  });

  return { cloudName, apiKey, apiSecret };
}

export function generateSignedUploadParams(folder: string) {
  const config = requireCloudinaryConfig();
  const timestamp = Math.round(Date.now() / 1000);
  const signature = cloudinary.utils.api_sign_request({ folder, timestamp }, config.apiSecret);

  return {
    signature,
    timestamp,
    cloudName: config.cloudName,
    apiKey: config.apiKey,
    folder,
  };
}

export function getCloudinaryResourceType(contentType: string | null): CloudinaryResourceType {
  const mediaType = contentType?.split(';', 1)[0].trim().toLowerCase();
  if (mediaType?.startsWith('image/')) {
    return 'image';
  }
  if (mediaType?.startsWith('video/') || mediaType?.startsWith('audio/')) {
    return 'video';
  }
  return 'raw';
}

export async function deleteCloudinaryAsset(
  publicId: string,
  resourceType: CloudinaryResourceType,
): Promise<void> {
  requireCloudinaryConfig();
  await cloudinary.uploader.destroy(publicId, { resource_type: resourceType });
}

export { getCloudinaryConfig };
