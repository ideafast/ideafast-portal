import type { ObjectId } from 'mongodb';

export type FieldReviewValue = string | number | boolean | null;

export interface FieldReviewMapping {
    original: FieldReviewValue;
    anonymized: FieldReviewValue;
}

export interface FieldReviewRule {
    original: string;
    proposed: string;
    logic: string;
    mappings?: FieldReviewMapping[];
    examples?: FieldReviewMapping[];
}

export interface ComparisonPair {
    _id: string;
    kind: 'pair';
    status: 'ready';
    isDefault?: boolean;
    createdTime?: number;
    sourceStudyId: string;
    targetStudyId: string;
    sourceVersionIds: string[];
    targetVersionIds: string[];
    sourceVersion: string;
    targetVersion: string;
    fieldTreatments?: Record<string, string>;
    fieldRules?: Record<string, FieldReviewRule>;
}

export interface ComparisonSubject {
    _id: ObjectId;
    kind: 'subject';
    pairId: string;
    sourceSubjectId: string;
    targetSubjectId: string;
    visits?: { source: string; target: string }[];
}

export interface ReviewComment {
    _id: string;
    pairId: string;
    revision: string;
    fieldId: string;
    subjectId: string | null;
    rowId: string | null;
    sourceVersionIds: string[];
    targetVersionIds: string[];
    authorId: string;
    authorName: string;
    createdAt: number;
    body: string;
}
