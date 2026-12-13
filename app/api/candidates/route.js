import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { candidateSchema } from '@/lib/validators';
import { normalizeCandidateData } from '@/lib/candidate-data';
import { resolveCandidateSkills, resolveSkillSetForWrite } from '@/lib/candidate-skills';
import { withInferredCityStateFromZip } from '@/lib/zip-code-lookup';
import {
	normalizeCandidateEducationRecords,
	normalizeCandidateWorkExperienceRecords
} from '@/lib/candidate-history';
import {
	CANDIDATE_ATTACHMENT_MAX_BYTES,
	hasValidAttachmentSignature,
	isAllowedCandidateAttachmentContentType,
	isAllowedCandidateAttachmentFileName
} from '@/lib/candidate-attachment-options';
import { buildCandidateAttachmentStorageKey, deleteObject, uploadObjectBuffer } from '@/lib/object-storage';
import { deriveResumeSearchTextFromBuffer } from '@/lib/candidate-resume-search';
import {
	AccessControlError,
	addScopeToWhere,
	getActingUser,
	getEntityScope,
	resolveOwnershipForWrite
} from '@/lib/access-control';
import { parseJsonBody, ValidationError } from '@/lib/request-validation';
import { logCreate } from '@/lib/audit-log';
import { createRecordId } from '@/lib/record-id';
import { ensureDefaultUnassignedDivision } from '@/lib/default-division';
import { enforceMutationThrottle } from '@/lib/mutation-throttle';
import { validateAndNormalizeCustomFieldValues } from '@/lib/custom-fields';

import { withApiLogging } from '@/lib/api-logging';
const candidateListInclude = {
	ownerUser: { select: { id: true, firstName: true, lastName: true, email: true, isActive: true } },
	division: { select: { id: true, name: true, accessMode: true } },
	candidateSkills: {
		include: {
			skill: {
				select: { id: true, name: true, category: true, isActive: true }
			}
		}
	},
	_count: { select: { submissions: true, notes: true, activities: true, attachments: true } },
	candidateEducations: {
		select: { id: true }
	},
	candidateWorkExperiences: {
		select: { id: true }
	},
	attachments: {
		where: { isResume: true },
		select: { id: true, isResume: true },
		take: 1
	},
	activities: {
		select: { createdAt: true, updatedAt: true, dueAt: true },
		orderBy: { updatedAt: 'desc' },
		take: 1
	},
	notes: {
		select: { createdAt: true, updatedAt: true },
		orderBy: { updatedAt: 'desc' },
		take: 1
	},
	submissions: {
		select: { createdAt: true, updatedAt: true },
		orderBy: { updatedAt: 'desc' },
		take: 1
	},
	interviews: {
		select: { createdAt: true, updatedAt: true, startsAt: true },
		orderBy: { updatedAt: 'desc' },
		take: 1
	},
	offers: {
		select: { createdAt: true, updatedAt: true, offeredOn: true },
		orderBy: { updatedAt: 'desc' },
		take: 1
	}
};

function toTime(value) {
	if (!value) return null;
	const date = new Date(value);
	const time = date.getTime();
	return Number.isNaN(time) ? null : time;
}

function resolveCandidateLastActivityAt(candidate) {
	const timestamps = [
		toTime(candidate.updatedAt),
		toTime(candidate.activities?.[0]?.updatedAt),
		toTime(candidate.activities?.[0]?.dueAt),
		toTime(candidate.activities?.[0]?.createdAt),
		toTime(candidate.notes?.[0]?.updatedAt),
		toTime(candidate.notes?.[0]?.createdAt),
		toTime(candidate.submissions?.[0]?.updatedAt),
		toTime(candidate.submissions?.[0]?.createdAt),
		toTime(candidate.interviews?.[0]?.updatedAt),
		toTime(candidate.interviews?.[0]?.startsAt),
		toTime(candidate.interviews?.[0]?.createdAt),
		toTime(candidate.offers?.[0]?.updatedAt),
		toTime(candidate.offers?.[0]?.offeredOn),
		toTime(candidate.offers?.[0]?.createdAt)
	].filter((value) => typeof value === 'number');

	if (timestamps.length === 0) return null;
	return new Date(Math.max(...timestamps)).toISOString();
}

function handleError(error, fallbackMessage) {
	if (error instanceof AccessControlError) {
		return NextResponse.json({ error: error.message }, { status: error.status });
	}
	if (error instanceof ValidationError) {
		return NextResponse.json({ error: error.message }, { status: error.status || 400 });
	}

	if (error.code === 'P2002') {
		return NextResponse.json({ error: 'Candidate email already exists.' }, { status: 409 });
	}

	return NextResponse.json({ error: fallbackMessage }, { status: 500 });
}

function fileValidationError(file) {
	if (!file || typeof file.arrayBuffer !== 'function') {
		return 'Upload a resume file.';
	}

	if (!file.name || !isAllowedCandidateAttachmentFileName(file.name)) {
		return 'Unsupported file type.';
	}

	if (!isAllowedCandidateAttachmentContentType(file.name, file.type)) {
		return 'Unsupported file content type.';
	}

	if (file.size <= 0) {
		return 'File is empty.';
	}

	if (file.size > CANDIDATE_ATTACHMENT_MAX_BYTES) {
		return `File exceeds ${Math.floor(CANDIDATE_ATTACHMENT_MAX_BYTES / (1024 * 1024))} MB limit.`;
	}

	return '';
}

async function parseCandidateCreatePayload(req) {
	const contentType = req.headers.get('content-type') || '';
	if (contentType.includes('multipart/form-data')) {
		const formData = await req.formData();
		const rawPayload = formData.get('payload');
		const parsedResumeAttachment = formData.get('file');

		if (typeof rawPayload !== 'string' || !rawPayload.trim()) {
			throw new ValidationError('Missing candidate payload.');
		}

		let body;
		try {
			body = JSON.parse(rawPayload);
		} catch {
			throw new ValidationError('Invalid candidate payload JSON.');
		}

		return { body, parsedResumeAttachment: parsedResumeAttachment || null };
	}

	return {
		body: await parseJsonBody(req),
		parsedResumeAttachment: null
	};
}

const DEFAULT_CANDIDATE_PAGE_SIZE = 25;
const MAX_CANDIDATE_PAGE_SIZE = 100;

function parseBoundedPositiveInt(rawValue, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
	if (rawValue == null || String(rawValue).trim() === '') return fallback;
	const parsed = Number.parseInt(String(rawValue).trim(), 10);
	if (!Number.isInteger(parsed) || parsed < min) return fallback;
	return Math.min(parsed, max);
}

function buildCandidateSearchClause(searchTerm) {
	const trimmed = String(searchTerm || '').trim();
	if (!trimmed) return null;

	const tokens = trimmed.split(/\s+/).filter(Boolean).slice(0, 5);
	if (tokens.length === 0) return null;

	const tokenClauses = tokens.map((token) => ({
		OR: [
			{ firstName: { contains: token } },
			{ lastName: { contains: token } },
			{ email: { contains: token } },
			{ currentJobTitle: { contains: token } },
			{ currentEmployer: { contains: token } },
			{ source: { contains: token } },
			{ status: { contains: token } },
			{ city: { contains: token } },
			{ state: { contains: token } },
			{ skillSet: { contains: token } },
			{ ownerUser: { is: { firstName: { contains: token } } } },
			{ ownerUser: { is: { lastName: { contains: token } } } },
			{ division: { is: { name: { contains: token } } } }
		]
	}));

	return tokenClauses.length === 1 ? tokenClauses[0] : { AND: tokenClauses };
}

function buildCandidateOrderBy(sortBy, sortDir) {
	const dir = String(sortDir || '').toLowerCase() === 'asc' ? 'asc' : 'desc';
	switch (String(sortBy || '').trim()) {
		case 'firstName':
			return [{ firstName: dir }, { id: 'desc' }];
		case 'lastName':
		case 'fullName':
		case 'displayName':
			return [{ lastName: dir }, { firstName: dir }, { id: 'desc' }];
		case 'email':
		case 'emailLabel':
			return [{ email: dir }, { id: 'desc' }];
		case 'status':
		case 'statusLabel':
			return [{ status: dir }, { id: 'desc' }];
		case 'currentTitle':
		case 'currentJobTitle':
			return [{ currentJobTitle: dir }, { id: 'desc' }];
		case 'ownerName':
			return [{ ownerUser: { firstName: dir } }, { ownerUser: { lastName: dir } }, { id: 'desc' }];
		case 'divisionName':
			return [{ division: { name: dir } }, { id: 'desc' }];
		case 'lastActivityAt':
		case 'lastActivityAtLabel':
		case 'updatedAt':
			return [{ updatedAt: dir }, { id: 'desc' }];
		case 'createdAt':
		default:
			return [{ createdAt: dir === 'asc' ? 'asc' : 'desc' }, { id: 'desc' }];
	}
}

async function getCandidatesHandler(req) {
	try {
		const actingUser = await getActingUser(req, { allowFallback: false });
		if (!actingUser) {
			throw new AccessControlError('Authentication required.', 401);
		}
		const searchParams = req?.nextUrl?.searchParams || new URL(req.url).searchParams;
		const hasPaginationParams =
			searchParams.has('page')
			|| searchParams.has('pageSize')
			|| searchParams.has('limit')
			|| searchParams.get('paginated') === 'true';

		const filterClauses = [];
		const searchText = searchParams.get('search') ?? searchParams.get('q') ?? '';
		const searchClause = buildCandidateSearchClause(searchText);
		if (searchClause) {
			filterClauses.push(searchClause);
		}

		const statusParam = String(searchParams.get('status') || '').trim();
		if (statusParam) {
			const statuses = statusParam
				.split(',')
				.map((value) => value.trim())
				.filter(Boolean);
			if (statuses.length === 1) {
				filterClauses.push({ status: statuses[0] });
			} else if (statuses.length > 1) {
				filterClauses.push({ status: { in: statuses } });
			}
		}

		const ownerIdParam = String(searchParams.get('ownerId') || '').trim();
		if (ownerIdParam) {
			if (ownerIdParam.toLowerCase() === 'unassigned' || ownerIdParam === 'null') {
				filterClauses.push({ ownerId: null });
			} else {
				const parsedOwnerId = Number.parseInt(ownerIdParam, 10);
				if (!Number.isInteger(parsedOwnerId) || parsedOwnerId <= 0) {
					return NextResponse.json({ error: 'Invalid ownerId filter.' }, { status: 400 });
				}
				filterClauses.push({ ownerId: parsedOwnerId });
			}
		}

		const divisionIdParam = String(searchParams.get('divisionId') || '').trim();
		if (divisionIdParam) {
			const parsedDivisionId = Number.parseInt(divisionIdParam, 10);
			if (!Number.isInteger(parsedDivisionId) || parsedDivisionId <= 0) {
				return NextResponse.json({ error: 'Invalid divisionId filter.' }, { status: 400 });
			}
			filterClauses.push({ divisionId: parsedDivisionId });
		}

		const sourceParam = String(searchParams.get('source') || '').trim();
		if (sourceParam) {
			filterClauses.push({ source: sourceParam });
		}

		const excludeArchived = ['true', '1'].includes(
			String(searchParams.get('excludeArchived') || '').trim().toLowerCase()
		);
		if (excludeArchived) {
			const archivedRows = await prisma.archivedEntity.findMany({
				where: { entityType: 'CANDIDATE' },
				select: { entityId: true }
			});
			const archivedIds = archivedRows.map((entry) => entry.entityId).filter(Boolean);
			if (archivedIds.length > 0) {
				filterClauses.push({ id: { notIn: archivedIds } });
			}
		}

		const baseWhere = filterClauses.length > 0 ? { AND: filterClauses } : undefined;
		const scopedWhere = addScopeToWhere(baseWhere, getEntityScope(actingUser));
		const orderBy = buildCandidateOrderBy(searchParams.get('sortBy'), searchParams.get('sortDir') || searchParams.get('sortOrder'));

		const formatCandidateRow = (candidate) => {
			const { activities, notes, submissions, interviews, offers, ...candidateRest } = candidate;
			return {
				...candidateRest,
				lastActivityAt: resolveCandidateLastActivityAt(candidate)
			};
		};

		if (!hasPaginationParams) {
			const candidates = await prisma.candidate.findMany({
				where: scopedWhere,
				orderBy,
				include: candidateListInclude
			});
			return NextResponse.json(candidates.map(formatCandidateRow));
		}

		const page = parseBoundedPositiveInt(searchParams.get('page'), 1, { min: 1 });
		const pageSize = parseBoundedPositiveInt(
			searchParams.get('pageSize') ?? searchParams.get('limit'),
			DEFAULT_CANDIDATE_PAGE_SIZE,
			{ min: 1, max: MAX_CANDIDATE_PAGE_SIZE }
		);
		const skip = (page - 1) * pageSize;

		const [total, candidates] = await prisma.$transaction([
			prisma.candidate.count({ where: scopedWhere }),
			prisma.candidate.findMany({
				where: scopedWhere,
				orderBy,
				include: candidateListInclude,
				skip,
				take: pageSize
			})
		]);

		const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);
		return NextResponse.json({
			items: candidates.map(formatCandidateRow),
			pagination: {
				page,
				pageSize,
				total,
				totalPages,
				hasNextPage: totalPages > 0 && page < totalPages,
				hasPrevPage: page > 1 && total > 0
			}
		});
	} catch (error) {
		return handleError(error, 'Failed to load candidates.');
	}
}

async function postCandidatesHandler(req) {
	let resumeUploadMeta = null;
	try {
		const mutationThrottleResponse = await enforceMutationThrottle(req, 'candidates.post');
		if (mutationThrottleResponse) {
			return mutationThrottleResponse;
		}

		const actingUser = await getActingUser(req, { allowFallback: false });
		const { body, parsedResumeAttachment } = await parseCandidateCreatePayload(req);
		const parsedResumeAttachmentFile = parsedResumeAttachment || null;
		const resumeAttachmentError = parsedResumeAttachmentFile
			? fileValidationError(parsedResumeAttachmentFile)
			: '';
		if (resumeAttachmentError) {
			return NextResponse.json({ error: resumeAttachmentError }, { status: 400 });
		}

		const resumeAttachmentBuffer = parsedResumeAttachmentFile
			? Buffer.from(await parsedResumeAttachmentFile.arrayBuffer())
			: null;
		if (parsedResumeAttachmentFile && resumeAttachmentBuffer && !hasValidAttachmentSignature(parsedResumeAttachmentFile.name, resumeAttachmentBuffer)) {
			return NextResponse.json({ error: 'Uploaded resume file contents do not match the allowed file format.' }, { status: 400 });
		}
		const resumeSearchText =
			parsedResumeAttachmentFile && resumeAttachmentBuffer
				? await deriveResumeSearchTextFromBuffer({
						buffer: resumeAttachmentBuffer,
						fileName: parsedResumeAttachmentFile.name,
						contentType: parsedResumeAttachmentFile.type
					})
				: '';
		const parsedFromResume = body?.parsedFromResume === true;
		const parsed = candidateSchema.safeParse(body);

		if (!parsed.success) {
			return NextResponse.json({ errors: parsed.error.flatten() }, { status: 400 });
		}
		const defaultDivisionForAdmin =
			actingUser?.role === 'ADMINISTRATOR' && !parsed.data.divisionId
				? await ensureDefaultUnassignedDivision(prisma)
				: null;
		const candidateInput = defaultDivisionForAdmin
			? { ...parsed.data, divisionId: defaultDivisionForAdmin.id }
			: parsed.data;
		const customFieldValidation = await validateAndNormalizeCustomFieldValues({
			prisma,
			moduleKey: 'candidates',
			customFieldsInput: candidateInput.customFields
		});
		if (customFieldValidation.errors.length > 0) {
			return NextResponse.json(
				{ error: customFieldValidation.errors.join(' ') },
				{ status: 400 }
			);
		}
		const candidateInputWithCustomFields = {
			...candidateInput,
			customFields: customFieldValidation.customFields
		};

		const stageChangeReason =
			typeof candidateInputWithCustomFields.stageChangeReason === 'string'
				? candidateInputWithCustomFields.stageChangeReason.trim()
				: '';
		const normalized = await withInferredCityStateFromZip(
			prisma,
			normalizeCandidateData(candidateInputWithCustomFields)
		);
		const resolvedSkills = await resolveCandidateSkills(
			candidateInputWithCustomFields.skillIds,
			candidateInputWithCustomFields.parsedSkillNames
		);
		const normalizedEducationRecords = normalizeCandidateEducationRecords(
			candidateInputWithCustomFields.educationRecords
		);
		const normalizedWorkExperienceRecords = normalizeCandidateWorkExperienceRecords(
			candidateInputWithCustomFields.workExperienceRecords
		);
		const resolvedSkillSet = await resolveSkillSetForWrite({
			normalizedSkillSet: normalized.skillSet,
			unmatchedParsedSkillNames: resolvedSkills.unmatchedParsedSkillNames,
			extraKnownSkillNames: resolvedSkills.skillNames
		});
		const lockOwnerToActingUser =
			parsedFromResume &&
			Boolean(actingUser?.id) &&
			actingUser.role !== 'ADMINISTRATOR' &&
			actingUser.role !== 'DIRECTOR';
		const ownership = await resolveOwnershipForWrite({
			actingUser,
			ownerIdInput: lockOwnerToActingUser ? actingUser.id : normalized.ownerId,
			divisionIdInput: normalized.divisionId
		});

		const candidate = await prisma.$transaction(async (tx) => {
			const createdCandidate = await tx.candidate.create({
				data: {
					...normalized,
					skillSet: resolvedSkillSet,
					resumeSearchText: resumeSearchText || null,
					ownerId: ownership.ownerId,
					divisionId: ownership.divisionId,
					...(resolvedSkills.hasSkillIds && resolvedSkills.skillIds.length > 0
						? {
								candidateSkills: {
									createMany: {
										data: resolvedSkills.skillIds.map((skillId) => ({ skillId })),
										skipDuplicates: true
									}
								}
							}
						: {}),
					...(normalizedEducationRecords.length > 0
						? {
								candidateEducations: {
									create: normalizedEducationRecords.map((record) => ({
										recordId: createRecordId('CED'),
										...record
									}))
								}
							}
						: {}),
					...(normalizedWorkExperienceRecords.length > 0
						? {
								candidateWorkExperiences: {
									create: normalizedWorkExperienceRecords.map((record) => ({
										recordId: createRecordId('CWR'),
										...record
									}))
								}
							}
						: {})
			},
				include: candidateListInclude
			});

			if (parsedResumeAttachmentFile && resumeAttachmentBuffer) {
				const attachmentFileName =
					parsedResumeAttachmentFile.name || `candidate-${createdCandidate.id}-resume`;
				const storageKey = buildCandidateAttachmentStorageKey(createdCandidate.id, attachmentFileName);
				const uploaded = await uploadObjectBuffer({
					key: storageKey,
					body: resumeAttachmentBuffer,
					contentType: parsedResumeAttachmentFile.type || 'application/octet-stream'
				});

				await tx.candidateAttachment.create({
					data: {
						recordId: createRecordId('CandidateAttachment'),
						candidateId: createdCandidate.id,
						fileName: attachmentFileName,
						isResume: true,
						contentType: parsedResumeAttachmentFile.type || null,
						sizeBytes: parsedResumeAttachmentFile.size,
						storageProvider: uploaded.storageProvider,
						storageBucket: uploaded.storageBucket,
						storageKey: uploaded.storageKey,
						uploadedByUserId: actingUser?.id || null
					}
				});

				resumeUploadMeta = {
					storageProvider: uploaded.storageProvider,
					storageBucket: uploaded.storageBucket,
					storageKey: uploaded.storageKey
				};
			}

			await tx.candidateStatusChange.create({
				data: {
					recordId: createRecordId('CSC'),
					candidateId: createdCandidate.id,
					fromStatus: null,
					toStatus: createdCandidate.status,
					reason: stageChangeReason || null,
					changedByUserId: actingUser?.id || null
				}
			});

			return createdCandidate;
		});
		await logCreate({
			actorUserId: actingUser?.id,
			entityType: 'CANDIDATE',
			entity: candidate
		});

		return NextResponse.json(candidate, { status: 201 });
	} catch (error) {
		if (resumeUploadMeta) {
			await deleteObject(resumeUploadMeta).catch(() => null);
		}

		return handleError(error, 'Failed to create candidate.');
	}
}

export const GET = withApiLogging('candidates.get', getCandidatesHandler);
export const POST = withApiLogging('candidates.post', postCandidatesHandler);
