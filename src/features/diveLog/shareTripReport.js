import { buildTripReportHtml, tripReportFileName } from './tripReport';

export async function shareTripReport(trip, bundles, options = {}) {
  const { Platform } = require('react-native');
  const Print = require('expo-print');
  const Sharing = require('expo-sharing');
  const { File, Paths } = require('expo-file-system');
  const html = buildTripReportHtml(trip, bundles, options);
  if (Platform.OS === 'web') {
    await Print.printAsync({ html });
    return;
  }
  if (!await Sharing.isAvailableAsync()) throw new Error('Sharing is not available on this device.');
  let result;
  try {
    const { renderLinkedPdf } = require('../../../modules/linked-pdf');
    result = await renderLinkedPdf(html, { width: 816, height: 1056 });
  } catch (error) {
    console.warn('Trip report is using the standard PDF renderer.', error);
  }
  result ||= await Print.printToFileAsync({ html, width: 612, height: 792 });
  const file = new File(Paths.cache, tripReportFileName(trip));
  await new File(result.uri).copy(file, { overwrite: true });
  await Sharing.shareAsync(file.uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf', dialogTitle: `Share ${trip.name} trip report` });
  return { uri: file.uri, numberOfPages: result.numberOfPages };
}
