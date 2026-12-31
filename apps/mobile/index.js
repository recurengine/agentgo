import 'react-native-get-random-values';
import { Buffer } from 'buffer';
import { registerRootComponent } from 'expo';
import { App } from './src/App';
import { installLoggingGlobalHandler } from './src/platform/logging/index';

globalThis.Buffer = Buffer;

installLoggingGlobalHandler();

registerRootComponent(App);
