import { CoreError, enumCoreErrors, enumDataTypes, enumUserTypes, type IData, type IField, type IUserWithoutToken } from '@itmat-broker/itmat-types';
import { createHash } from 'node:crypto';
import { MongoServerError, ObjectId } from 'mongodb';
import type { ComparisonPair, ComparisonSubject, FieldReviewMapping, FieldReviewRule, FieldReviewValue } from '../database/anonymization';
import type { DataCore } from './dataCore';

const unassignedTable = 'No table assigned';
const maximumRowsPerSide = 20_000;
const examplesPerField = 4;
const commentsPerPage = 25;

export interface ComparisonValue {
    value: unknown;
    label?: string;
    visit: string;
    unit?: string;
}

export interface ComparisonRow {
    rowId: string;
    fieldId: string;
    fieldName: string;
    treatment?: string;
    original: ComparisonValue | null;
    anonymized: ComparisonValue | null;
}

export interface DictionaryValue {
    value: Exclude<FieldReviewValue, null>;
    label?: string;
    unit?: string;
}

interface ReviewTarget {
    pairId: string;
    revision: string;
    fieldId: string;
    subjectId?: string;
    rowId?: string;
}

interface CommentCursor {
    id: string;
    createdAt: number;
}

function comparisonRevision(pair: ComparisonPair) {
    return createHash('sha256').update(JSON.stringify([
        pair.sourceStudyId, [...pair.sourceVersionIds].sort(),
        pair.targetStudyId, [...pair.targetVersionIds].sort()
    ])).digest('hex');
}

function tableOf(field: IField) {
    const table = field.metadata?.['table'];
    return (typeof table === 'string' ? table.trim() : '') || unassignedTable;
}

function accessDenied() {
    return new CoreError(enumCoreErrors.NO_PERMISSION_ERROR, 'You need read access to both complete datasets to compare them.');
}

function fieldOptions(field?: IField) {
    const options = new Map<string, DictionaryValue>();
    if (field?.dataType === enumDataTypes.BOOLEAN) {
        for (const value of [false, true]) options.set(String(value), { value });
    } else if (field?.dataType === enumDataTypes.CATEGORICAL) {
        for (const { code, description } of field.categoricalOptions ?? []) {
            options.set(String(code), { value: code, label: description, unit: field.unit });
        }
    }
    return options;
}

function reviewRule(field: IField, target?: IField, treatment?: string): FieldReviewRule {
    const categories = target?.categoricalOptions?.map(option => option.description || option.code) ?? [];
    const categorySummary = categories.length && categories.length <= 8 ? ` Release categories: ${categories.join(', ')}.` : '';
    const original = field.description?.trim() || field.unit || '—';
    const record = (proposed: string, logic: string) => ({ original, proposed, logic });
    switch (treatment) {
        case 'retained':
            return record('Retain', field.dataType === enumDataTypes.STRING
                ? 'Unchanged. Blank unreviewed text and participant IDs.'
                : 'Unchanged');
        case 'removed by plan':
            return record('Remove field', 'Omit from release.');
        case 'relative date':
            return record('Convert to relative time', `Use ${target?.unit || 'days or seconds from baseline'}. Use first visit or earliest assessment as baseline. Blank missing inputs.`);
        case 'age band':
            return record('Replace with an age band', `Band age at the same visit. Blank missing ages and ages under 18.${categorySummary}`);
        case 'outlier bands':
            return record('Band extreme values', 'Band values outside Q1 − 3 × IQR and Q3 + 3 × IQR, with limits rounded outward to multiples of 5.');
        case 'rare categories pooled':
            return record('Pool rare categories', 'Pool categories with fewer than 10 distinct participants. Blank the pool if it stays below 10.');
        case 'file content pending review':
        case 'unreviewed narrative or device metadata':
            return record('Withhold pending review', 'Omit until reviewed.');
        case 'insufficient interval data':
            return record('Withhold field', 'Insufficient interval data.');
        default:
            return record(treatment || 'Not documented', `${target?.description?.trim() || 'No algorithm documented for this field.'}${categorySummary}`);
    }
}

export class AnonymizationCore {
    constructor(private readonly data: DataCore) { }

    private get configuration() {
        const collection = this.data.db.collections.anonymization_config_collection;
        if (!collection) throw new CoreError(enumCoreErrors.DATABASE_ERROR, 'Anonymization configuration collection is not configured.', 'SERVICE_UNAVAILABLE');
        return collection;
    }

    private get comments() {
        const collection = this.data.db.collections.anonymization_comments_collection;
        if (!collection) throw new CoreError(enumCoreErrors.DATABASE_ERROR, 'Anonymization comments collection is not configured.', 'SERVICE_UNAVAILABLE');
        return collection;
    }

    private async readableStudies(user: IUserWithoutToken | undefined) {
        if (!user) throw new CoreError(enumCoreErrors.NOT_LOGGED_IN, 'Sign in to review anonymization.');
        if (user.type === enumUserTypes.GUEST) throw accessDenied();
        const roles = await this.data.permissionCore.getRolesOfUser(user, user.id);
        // The comparison exposes the subject crosswalk, so a property- or field-restricted role is insufficient.
        return new Set(roles.filter(role => role.dataPermissions?.some(permission =>
            (permission.permission & 4) !== 0 && permission.fields?.some(field => field === '.*' || field === '^.*$') &&
            !Object.keys(permission.dataProperties ?? {}).length
        )).map(role => role.studyId));
    }

    private async pairWithAccess(user: IUserWithoutToken | undefined, pairId: string, includeFieldRules = false) {
        const allowed = await this.readableStudies(user);
        const pair = await this.data.db.collections.anonymization_config_collection?.findOne<ComparisonPair>({
            _id: pairId, kind: 'pair', status: 'ready', sourceStudyId: { $in: Array.from(allowed) }, targetStudyId: { $in: Array.from(allowed) }
        }, includeFieldRules ? undefined : { projection: { fieldRules: 0 } });
        if (!pair || !(await this.studyNames(pair))) throw accessDenied();
        return pair;
    }

    private async studyNames(pair: ComparisonPair) {
        if (pair.sourceStudyId === pair.targetStudyId || !Array.isArray(pair.sourceVersionIds) || !Array.isArray(pair.targetVersionIds) ||
            !pair.sourceVersionIds.length || !pair.targetVersionIds.length) return null;
        const studies = await this.data.db.collections.studies_collection.find(
            { 'id': { $in: [pair.sourceStudyId, pair.targetStudyId] }, 'life.deletedTime': null },
            { projection: { id: 1, name: 1, dataVersions: 1 } }
        ).toArray();
        const source = studies.find(study => study.id === pair.sourceStudyId);
        const target = studies.find(study => study.id === pair.targetStudyId);
        if (!source || !target ||
            !pair.sourceVersionIds.every(id => source.dataVersions.some(version => version.id === id)) ||
            !pair.targetVersionIds.every(id => target.dataVersions.some(version => version.id === id))) return null;
        return { sourceName: source.name, targetName: target.name };
    }

    async list(user: IUserWithoutToken | undefined) {
        const allowed = Array.from(await this.readableStudies(user));
        const configuration = this.data.db.collections.anonymization_config_collection;
        if (!configuration) return [];
        const pairs = await configuration.find<ComparisonPair>({
            kind: 'pair', status: 'ready', sourceStudyId: { $in: allowed }, targetStudyId: { $in: allowed }
        }, { projection: { fieldRules: 0 } }).sort({ isDefault: -1, createdTime: -1 }).toArray();
        const results: { id: string; revision: string; sourceName: string; targetName: string; sourceVersion: string; targetVersion: string }[] = [];
        for (const pair of pairs) {
            const names = await this.studyNames(pair);
            if (names) results.push({
                id: pair._id, revision: comparisonRevision(pair), ...names, sourceVersion: pair.sourceVersion, targetVersion: pair.targetVersion
            });
        }
        return results;
    }

    async overview(user: IUserWithoutToken | undefined, pairId: string, includeSubjects = true) {
        const pair = await this.pairWithAccess(user, pairId);
        const [fields, subjects] = await Promise.all([
            this.data.getStudyFields(user, pair.sourceStudyId, pair.sourceVersionIds),
            includeSubjects ? this.configuration.find<ComparisonSubject>(
                { kind: 'subject', pairId }, { projection: { sourceSubjectId: 1 } }
            ).sort({ sourceSubjectId: 1 }).toArray() : []
        ]);
        return {
            tables: Array.from(new Set(fields.filter(field => field.dataType !== enumDataTypes.FILE).map(tableOf))).sort(),
            subjects: subjects.map(subject => ({ id: subject._id.toHexString(), label: subject.sourceSubjectId }))
        };
    }

    async compare(user: IUserWithoutToken | undefined, pairId: string, subjectId: string, table: string) {
        const pair = await this.pairWithAccess(user, pairId);
        const subject = await this.subjectForPair(pairId, subjectId);
        const { originalFields, anonymizedFields } = await this.fieldsForTable(user, pair, table);
        const rows = await this.compareSubject(pair, subject, originalFields, anonymizedFields);
        const originalTypes = new Map(originalFields.map(field => [field.fieldId, field.dataType]));
        return {
            originalSubjectId: subject.sourceSubjectId,
            anonymizedSubjectId: subject.targetSubjectId,
            rows: rows.map(row => ({ ...row, originalType: originalTypes.get(row.fieldId) }))
        };
    }

    async reviewComments(user: IUserWithoutToken | undefined, target: ReviewTarget, cursor?: CommentCursor) {
        const { match } = await this.reviewThread(user, target);
        const comments = await this.comments.find({
            ...match, ...(cursor && { $or: [
                { createdAt: { $lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, _id: { $lt: cursor.id } }
            ] })
        }, { projection: { authorName: 1, createdAt: 1, body: 1 }, maxTimeMS: 5000 })
            .sort({ createdAt: -1, _id: -1 }).limit(commentsPerPage + 1).toArray();
        const page = comments.slice(0, commentsPerPage);
        const last = page[page.length - 1];
        return {
            comments: page.map(({ _id, authorName, createdAt, body }) => ({ id: _id, authorName, createdAt, body })),
            nextCursor: comments.length > commentsPerPage ? { id: last._id, createdAt: last.createdAt } : undefined
        };
    }

    async addReviewComment(user: IUserWithoutToken | undefined, target: ReviewTarget, requestId: string, body: string) {
        if (!user) throw new CoreError(enumCoreErrors.NOT_LOGGED_IN, 'Sign in to review anonymization.');
        const { pair, match } = await this.reviewThread(user, target);
        const [originalFields, anonymizedFields] = await Promise.all([
            this.data.getStudyFields(user, pair.sourceStudyId, pair.sourceVersionIds, [target.fieldId]),
            target.subjectId ? this.data.getStudyFields(user, pair.targetStudyId, pair.targetVersionIds, [target.fieldId]) : []
        ]);
        const originalField = originalFields.find(field => field.dataType !== enumDataTypes.FILE);
        const invalidTarget = () => new CoreError(enumCoreErrors.CLIENT_ACTION_ON_NON_EXISTENT_ENTRY, 'This comparison row is no longer available.');
        if (!originalField) throw invalidTarget();
        if (target.subjectId) {
            const subject = await this.subjectForPair(pair._id, target.subjectId);
            const rows = await this.compareSubject(pair, subject, [originalField], anonymizedFields.filter(field => field.dataType !== enumDataTypes.FILE));
            if (!rows.some(row => !target.rowId || row.rowId === target.rowId)) throw invalidTarget();
        }
        const collection = this.comments;
        const authorName = [user.firstname, user.lastname].filter(Boolean).join(' ').trim() || user.username || 'Reviewer';
        try {
            await collection.insertOne({
                _id: requestId, ...match, sourceVersionIds: pair.sourceVersionIds, targetVersionIds: pair.targetVersionIds,
                authorId: user.id, authorName, body, createdAt: Date.now()
            });
        } catch (error) {
            if (!(error instanceof MongoServerError) || error.code !== 11000) throw error;
            // Retrying the same submission after a dropped response must not add a second comment.
            if (!await collection.findOne({ _id: requestId, ...match, authorId: user.id, body }, { projection: { _id: 1 } })) {
                throw new CoreError(enumCoreErrors.CLIENT_MALFORMED_INPUT, 'This submission is already in use.', 'CONFLICT');
            }
        }
        return { id: requestId };
    }

    private async reviewThread(user: IUserWithoutToken | undefined, target: ReviewTarget) {
        const pair = await this.pairWithAccess(user, target.pairId);
        if (target.revision !== comparisonRevision(pair)) {
            throw new CoreError(enumCoreErrors.CLIENT_MALFORMED_INPUT, 'This comparison has changed. Reload the page to review the current version.', 'CONFLICT');
        }
        return {
            pair,
            match: {
                pairId: pair._id, revision: target.revision, fieldId: target.fieldId,
                subjectId: target.subjectId ?? null, rowId: target.rowId ?? null
            }
        };
    }

    private async subjectForPair(pairId: string, subjectId: string) {
        const subject = await this.configuration.findOne<ComparisonSubject>({
            _id: new ObjectId(subjectId), kind: 'subject', pairId
        });
        if (!subject) throw accessDenied();
        return subject;
    }

    async fieldRules(user: IUserWithoutToken | undefined, pairId: string, table: string) {
        const pair = await this.pairWithAccess(user, pairId, true);
        const { originalFields, anonymizedFields } = await this.fieldsForTable(user, pair, table);
        const targets = new Map(anonymizedFields.map(field => [field.fieldId, field]));
        return originalFields.map(field => {
            const treatment = pair.fieldTreatments?.[field.fieldId];
            const { original, proposed, logic } = pair.fieldRules?.[field.fieldId] ?? reviewRule(field, targets.get(field.fieldId), treatment);
            return {
                fieldId: field.fieldId,
                fieldName: field.fieldName,
                originalType: field.dataType,
                treatment,
                rule: { original, proposed, logic }
            };
        });
    }

    async fieldMappings(user: IUserWithoutToken | undefined, pairId: string, table: string, fieldId: string) {
        const pair = await this.pairWithAccess(user, pairId, true);
        const { originalFields: [source], anonymizedFields: [target] } = await this.fieldsForTable(user, pair, table, [fieldId]);
        if (!source) return null;

        const treatment = pair.fieldTreatments?.[fieldId];
        const rule = pair.fieldRules?.[fieldId];
        const originalOptions = fieldOptions(source);
        const anonymizedOptions = fieldOptions(target);
        const rules = rule?.mappings ?? Array.from(originalOptions, ([code, option]): FieldReviewMapping | null => {
            const counterpart = anonymizedOptions.get(code);
            if (treatment === 'retained' && counterpart) return { original: option.value, anonymized: counterpart.value };
            if (treatment === 'removed by plan') return { original: option.value, anonymized: null };
            return null;
        }).filter(mapping => mapping !== null);

        const valueFor = (options: Map<string, DictionaryValue>, value: FieldReviewValue, field?: IField): DictionaryValue | null =>
            value == null ? null : options.get(String(value)) ?? { value, unit: typeof value === 'number' ? field?.unit : undefined };
        const format = ({ original, anonymized }: FieldReviewMapping) => ({
            original: valueFor(originalOptions, original, source),
            anonymized: valueFor(anonymizedOptions, anonymized, target)
        });
        const mappings = rules.map(format);
        const examples = (rule?.examples ?? []).slice(0, examplesPerField).map(format);
        for (const rule of rules) {
            if (rule.original != null) originalOptions.delete(String(rule.original));
            if (rule.anonymized != null) anonymizedOptions.delete(String(rule.anonymized));
        }
        return {
            mappings,
            originalOptions: Array.from(originalOptions.values()),
            anonymizedOptions: Array.from(anonymizedOptions.values()),
            examples
        };
    }

    private async fieldsForTable(user: IUserWithoutToken | undefined, pair: ComparisonPair, table: string, fieldIds?: string[]) {
        const [sourceFields, targetFields] = await Promise.all([
            this.data.getStudyFields(user, pair.sourceStudyId, pair.sourceVersionIds, fieldIds),
            this.data.getStudyFields(user, pair.targetStudyId, pair.targetVersionIds, fieldIds)
        ]);
        const originalFields = sourceFields.filter(field => field.dataType !== enumDataTypes.FILE && tableOf(field) === table);
        const originalIds = new Set(originalFields.map(field => field.fieldId));
        const anonymizedFields = targetFields.filter(field => field.dataType !== enumDataTypes.FILE && originalIds.has(field.fieldId));
        return { originalFields, anonymizedFields };
    }

    private async compareSubject(pair: ComparisonPair, subject: ComparisonSubject, originalFields: IField[], anonymizedFields: IField[]) {
        const [original, anonymized] = await Promise.all([
            this.patientRows(pair.sourceStudyId, pair.sourceVersionIds, subject.sourceSubjectId, originalFields),
            this.patientRows(pair.targetStudyId, pair.targetVersionIds, subject.targetSubjectId, anonymizedFields)
        ]);
        const changedVisits = new Map(subject.visits?.map(visit => [visit.source, visit.target]));
        const originalDefinitions = new Map(originalFields.map(field => [field.fieldId, field]));
        const targetDefinitions = new Map(anonymizedFields.map(field => [field.fieldId, field]));
        const rows = new Map<string, ComparisonRow>();
        for (const record of original) {
            const field = originalDefinitions.get(record.fieldId);
            if (!field) continue;
            const visit = String(record.properties?.['visitId'] ?? '');
            const key = this.recordKey(field, record, changedVisits.get(visit) ?? visit);
            rows.set(key, {
                rowId: createHash('sha256').update(key).digest('hex'),
                fieldId: record.fieldId, fieldName: field.fieldName, treatment: pair.fieldTreatments?.[record.fieldId],
                original: this.valueFor(field, record), anonymized: null
            });
        }
        for (const record of anonymized) {
            const field = targetDefinitions.get(record.fieldId);
            if (!field) continue;
            const matchingField = originalDefinitions.get(record.fieldId) ?? field;
            const key = this.recordKey(matchingField, record);
            const value = this.valueFor(field, record);
            const row = rows.get(key);
            if (row) row.anonymized = value;
            else rows.set(key, {
                rowId: createHash('sha256').update(key).digest('hex'),
                fieldId: record.fieldId, fieldName: field.fieldName, treatment: pair.fieldTreatments?.[record.fieldId],
                original: null, anonymized: value
            });
        }
        return Array.from(rows.values());
    }

    private async patientRows(studyId: string, versions: string[], subjectId: string, fields: IField[]) {
        if (!fields.length) return [];
        const numeric = Number(subjectId);
        const subjectIds = Number.isFinite(numeric) && String(numeric) === subjectId ? [subjectId, numeric] : [subjectId];
        const records = await this.data.db.collections.data_collection.find({
            studyId, 'dataVersion': { $in: versions }, 'properties.subjectId': { $in: subjectIds }, 'fieldId': { $in: fields.map(field => field.fieldId) }
        }, { projection: { 'fieldId': 1, 'value': 1, 'properties': 1, 'life.createdTime': 1, 'life.deletedTime': 1 }, maxTimeMS: 15000 })
            .limit(maximumRowsPerSide + 1).toArray();
        if (records.length > maximumRowsPerSide) {
            throw new CoreError(enumCoreErrors.CLIENT_MALFORMED_INPUT, 'This patient and table exceed the current comparison limit.');
        }
        // Match the data API: choose the latest clip for each field-defined property key, then apply deletion markers.
        const definitions = new Map(fields.map(field => [field.fieldId, field]));
        const latest = new Map<string, IData>();
        for (const record of records) {
            const field = definitions.get(record.fieldId);
            if (!field) continue;
            const key = this.recordKey(field, record);
            const previous = latest.get(key);
            if (!previous || record.life.createdTime > previous.life.createdTime ||
                (record.life.createdTime === previous.life.createdTime && record.life.deletedTime != null)) latest.set(key, record);
        }
        return Array.from(latest.values()).filter(record => record.life.deletedTime == null);
    }

    private recordKey(field: IField, record: IData, visit = String(record.properties?.['visitId'] ?? '')) {
        const keys = (field.properties ?? []).filter(property => property.name !== 'subjectId').map(({ name }) => {
            if (name === 'visitId') return [visit];
            const value = record.properties?.[name];
            return value === undefined ? [] : [value];
        });
        return JSON.stringify([field.fieldId, keys]);
    }

    private valueFor(field: IField, record: IData): ComparisonValue {
        const label = field.categoricalOptions?.find(option => option.code === String(record.value))?.description;
        return { value: record.value ?? null, label, visit: String(record.properties?.['visitId'] ?? ''), unit: field.unit };
    }
}
