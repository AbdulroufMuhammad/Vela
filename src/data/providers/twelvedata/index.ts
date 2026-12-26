// Public entry for the Twelve Data provider, published as the `vela/providers/twelvedata`
// subpath. No provider is bundled into the main entry — register this one explicitly:
//   import { TwelveDataProvider } from 'vela/providers/twelvedata';
//   chart.data.registerProvider('twelvedata', new TwelveDataProvider({ baseUrl: '/twelvedata' }));
export { TwelveDataProvider, type TwelveDataOptions } from './TwelveDataProvider';
export type { SymbolDescriptor, ProviderInfo, DataProvider } from '../../../core/ports/DataProvider';
