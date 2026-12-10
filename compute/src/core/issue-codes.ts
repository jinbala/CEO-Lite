/** 校验问题码：解析器、校验器和告警文案共用，避免各处自造字符串。 */
export const ISSUE = {
  unknownFileType: 'unknown_file_type',
  missingColumn: 'missing_column',
  badDate: 'bad_date',
  futureDate: 'future_date',
  duplicateKey: 'duplicate_key',
  duplicateSku: 'duplicate_sku',
  skcCrossShop: 'skc_cross_shop',
  negativeNumber: 'negative_number',
  missingRequiredValue: 'missing_required_value',
  emptyFile: 'empty_file',
  badFile: 'bad_file',
  windowNotFound: 'window_not_found',
} as const;

export type IssueCode = (typeof ISSUE)[keyof typeof ISSUE];
