import { Platform } from 'react-native';
import type { ServerClientInfo } from '@agentgo/client/server';
import { aboutVersion, getBuildInfo } from '../build-info.js';
import { mobileOsVersion } from './device-label.js';

/** 移动端调用服务端时上报的客户端元数据；仅用于请求日志观测。 */
export function mobileClientInfo(): ServerClientInfo {
  return {
    name: 'mobile',
    version: aboutVersion(getBuildInfo()),
    os: Platform.OS,
    osVersion: mobileOsVersion(),
  };
}
