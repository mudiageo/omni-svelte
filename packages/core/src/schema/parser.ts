import * as ts from 'typescript';
import { readFileSync } from 'fs';
import type { Schema, FieldDefinition, SchemaConfig } from './types.js';
import { isIndexWhereExpr } from './where.js';

class IndexWhereValidationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'IndexWhereValidationError';
	}
}

const INDEX_WHERE_OPS = new Set([
	'isNull',
	'isNotNull',
	'eq',
	'ne',
	'gt',
	'gte',
	'lt',
	'lte',
	'and',
	'or'
]);

function requireWhereField(value: unknown, helper: string): string {
	if (typeof value !== 'string' || value.trim() === '') {
		throw new IndexWhereValidationError(`${helper}() expects a non-empty field name`);
	}
	return value;
}

function isWhereValue(value: unknown): boolean {
	return (
		value === null ||
		typeof value === 'string' ||
		typeof value === 'number' ||
		typeof value === 'boolean'
	);
}

/**
 * Parser strategy interface
 */
export interface ISchemaParser {
	parseSchemas(filePath: string): Promise<Schema[]>;
}

/**
 * Main schema parser that wraps both AST and regex strategies
 */
export class SchemaParser implements ISchemaParser {
	private config: SchemaConfig;

	constructor(config: SchemaConfig) {
		this.config = config;
	}

	async parseSchemas(filePath: string): Promise<Schema[]> {
		const strategy = this.config.parsing?.strategy || 'regex';

		switch (strategy) {
			case 'ast':
				return this.parseWithAST(filePath);
			case 'regex':
			default:
				return this.parseWithRegex(filePath);
		}
	}

	private async parseWithAST(filePath: string): Promise<Schema[]> {
		try {
			const astParser = new ASTSchemaParser(this.config);
			return await astParser.parseSchemas(filePath);
		} catch (error) {
			if (error instanceof IndexWhereValidationError) throw error;
			if (this.config.dev?.logLevel !== 'silent') {
				console.error(`AST parsing failed for ${filePath}:`, error);
			}

			// Fallback to regex if enabled
			if (this.config.parsing?.fallbackToRegex) {
				if (this.config.dev?.logLevel === 'debug') {
					console.log(`Falling back to regex parsing for ${filePath}`);
				}
				return this.parseWithRegex(filePath);
			}

			return [];
		}
	}

	private async parseWithRegex(filePath: string): Promise<Schema[]> {
		const regexParser = new RegexSchemaParser(this.config);
		return await regexParser.parseSchemas(filePath);
	}
}

/**
 * Legacy regex-based parser for backward compatibility
 */
export class RegexSchemaParser implements ISchemaParser {
	constructor(private config: SchemaConfig) {}

	async parseSchemas(filePath: string): Promise<Schema[]> {
		try {
			const content = readFileSync(filePath, 'utf8');
			const schemas: Schema[] = [];

			const defineRegex =
				/export\s+const\s+(\w+Schema)\s*=\s*defineSchema\s*\(\s*['"`](\w+)['"`]\s*,/g;
			let match;

			while ((match = defineRegex.exec(content)) !== null) {
				const schemaName = match[2];
				const startIndex = defineRegex.lastIndex;

				let fieldsContent = '';
				let configContent = '';

				let depth = 0;
				let inString = false;
				let stringChar = '';
				let currentBlock = '';
				let i = startIndex;
				let started = false;

				for (; i < content.length; i++) {
					const char = content[i];
					if (!inString && (char === '"' || char === "'" || char === '`')) {
						inString = true;
						stringChar = char;
					} else if (inString && char === stringChar && content[i - 1] !== '\\') {
						inString = false;
					}

					if (!inString) {
						if (char === '{') {
							depth++;
							started = true;
						}
						if (char === '}') {
							depth--;
							if (started && depth === 0) {
								currentBlock += char;
								fieldsContent = currentBlock;
								currentBlock = '';
								i++;
								break;
							}
						}
					}
					if (started) currentBlock += char;
				}

				let hasConfig = false;
				for (; i < content.length; i++) {
					const char = content[i];
					if (char === ',') {
						hasConfig = true;
						i++;
						break;
					}
					if (char === ')' || char === ';') break;
					if (char.trim()) break;
				}

				if (hasConfig) {
					depth = 0;
					inString = false;
					currentBlock = '';
					started = false;
					for (; i < content.length; i++) {
						const char = content[i];
						if (!inString && (char === '"' || char === "'" || char === '`')) {
							inString = true;
							stringChar = char;
						} else if (inString && char === stringChar && content[i - 1] !== '\\') {
							inString = false;
						}

						if (!inString) {
							if (char === '{') {
								depth++;
								started = true;
							}
							if (char === '}') {
								depth--;
								if (started && depth === 0) {
									currentBlock += char;
									configContent = currentBlock;
									break;
								}
							}
						}
						if (started) currentBlock += char;
					}
				}

				if (fieldsContent) {
					fieldsContent = fieldsContent.trim().replace(/^\{/, '').replace(/\}$/, '');
					configContent = configContent
						? configContent.trim().replace(/^\{/, '').replace(/\}$/, '')
						: '';

					const rawFields = this.extractFields(fieldsContent, content);
					const fields: Record<string, any> = {};
					const relations: Record<string, any> = {};

					for (const [key, def] of Object.entries(rawFields)) {
						if (def.kind) {
							relations[key] = def;
						} else if (def.type) {
							fields[key] = def;
						}
					}

					schemas.push({
						name: schemaName,
						fields,
						relations,
						config: this.extractConfig(configContent),
						filePath
					});
				}
			}

			if (schemas.length === 0 && this.config.dev?.logLevel === 'debug') {
				console.warn(`No schema definitions found in ${filePath}`);
			}

			return schemas;
		} catch (error) {
			if (this.config.dev?.logLevel !== 'silent') {
				console.error(`Error parsing schema file ${filePath}:`, error);
			}
			return [];
		}
	}

	private parseSchemaFromMatch(
		match: string,
		filePath: string,
		fullContent: string = ''
	): Schema | null {
		// Deprecated: logic moved to parseSchemas to handle brace balancing
		return null;
	}

	private extractFields(fieldsContent: string, fullContent: string = ''): Record<string, any> {
		const fields: Record<string, any> = {};

		try {
			// Strip comments to avoid breaking the primitive extraction
			fieldsContent = fieldsContent.replace(/\/\/.*$/gm, '');
			fieldsContent = fieldsContent.replace(/\/\*[\s\S]*?\*\//g, '');

			// Enhanced field extraction that handles nested objects
			let depthBrace = 0;
			let depthParen = 0;
			let depthBracket = 0;
			let currentField = '';
			let currentFieldName = '';
			let inString = false;
			let stringChar = '';
			let i = 0;

			while (i < fieldsContent.length) {
				const char = fieldsContent[i];

				// Handle string boundaries
				if (!inString && (char === '"' || char === "'" || char === '`')) {
					inString = true;
					stringChar = char;
				} else if (inString && char === stringChar && fieldsContent[i - 1] !== '\\') {
					inString = false;
					stringChar = '';
				}

				if (!inString) {
					if (char === '{') depthBrace++;
					if (char === '}') depthBrace--;
					if (char === '(') depthParen++;
					if (char === ')') depthParen--;
					if (char === '[') depthBracket++;
					if (char === ']') depthBracket--;

					// Field separator at root level
					if (depthBrace === 0 && depthParen === 0 && depthBracket === 0 && char === ',') {
						if (currentFieldName && currentField) {
							fields[currentFieldName] = this.parseFieldDefinition(currentField, fullContent);
						}
						currentField = '';
						currentFieldName = '';
						i++;
						continue;
					}

					// Field name separator
					if (
						depthBrace === 0 &&
						depthParen === 0 &&
						depthBracket === 0 &&
						char === ':' &&
						!currentFieldName
					) {
						currentFieldName = currentField.trim();
						currentField = '';
						i++;
						continue;
					}
				}

				currentField += char;
				i++;
			}

			// Handle the last field
			if (currentFieldName && currentField) {
				fields[currentFieldName] = this.parseFieldDefinition(currentField, fullContent);
			}
		} catch (error) {
			console.warn('Error extracting fields:', error);
		}

		return fields;
	}

	private parseFieldDefinition(fieldDef: string, fullContent: string = ''): any {
		const field: any = {};

		try {
			// Clean up the field definition
			fieldDef = fieldDef
				.trim()
				.replace(/^\s*\{\s*/, '')
				.replace(/\s*\}\s*$/, '');

			// Resolve local helper functions (e.g. `id: pk()`, `orgId: orgId().required()`)
			if (!fieldDef.includes('field.') && !fieldDef.includes('relation.') && fullContent) {
				const callMatch = fieldDef.match(/^([a-zA-Z0-9_$]+)\s*\(\s*\)/);
				if (callMatch) {
					const helperName = callMatch[1];
					const escapedHelperName = helperName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
					const helperRegex = new RegExp(
						`(?:export\\s+)?(?:const|let|var)\\s+${escapedHelperName}\\s*=\\s*(?:\\([^)]*\\)|[a-zA-Z0-9_$]+)\\s*=>\\s*([\\s\\S]*?)(?:;|(?:\\n\\s*(?:export|const|let|var|function|\\/\\*|\\/\\/|$)))`
					);
					const helperMatch = fullContent.match(helperRegex);
					if (helperMatch) {
						fieldDef = fieldDef.replace(callMatch[0], helperMatch[1].trim());
					}
				}
			}

			// Extract type (standard object literal)
			const typeMatch = fieldDef.match(/type:\s*['"`](\w+)['"`]/);
			if (typeMatch) field.type = typeMatch[1];

			// Extract type from fluent field API
			const fluentTypeMatch = fieldDef.match(/field\s*\.\s*(\w+)\s*\(/);
			if (fluentTypeMatch) {
				field.type = fluentTypeMatch[1];
				if (fieldDef.includes('.primaryKey()')) field.primary = true;
				if (fieldDef.includes('.required()')) field.required = true;
				if (fieldDef.includes('.unique()')) field.unique = true;
				if (fieldDef.includes('.optional()')) field.optional = true;
				if (fieldDef.includes('.defaultRandom()')) field.defaultRandom = true;
				if (fieldDef.includes('withTimezone')) field.withTimezone = true;
				// timestamptz implies withTimezone
				if (fluentTypeMatch[1] === 'timestamptz') field.withTimezone = true;
				if (fieldDef.includes('.hidden()')) field.hidden = true;

				if (field.type === 'reference') {
					const stringMatch = fieldDef.match(
						/field\s*\.\s*reference\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/
					);
					if (stringMatch) {
						field.target = { kind: 'system', key: stringMatch[1] };
					} else {
						const thunkMatch = fieldDef.match(
							/field\s*\.\s*reference\s*\(\s*(?:\(\s*\)\s*=>|function\s*\(\s*\)\s*\{?\s*return)?\s*([a-zA-Z0-9_.]+)\s*\}?\s*\)/
						);
						if (thunkMatch) {
							const targetIdentifier = thunkMatch[1];
							if (targetIdentifier.startsWith('auth.')) {
								const authKey = targetIdentifier.split('.')[1];
								field.target = { kind: 'system', key: authKey };
							} else {
								let targetTableName = targetIdentifier.replace(/Schema$/i, '');
								if (!targetTableName.endsWith('s')) targetTableName += 's';
								if (fullContent) {
									const tableMatch = new RegExp(
										targetIdentifier + '\\s*=\\s*defineSchema\\s*\\(\\s*[\'"`]([^\'"`]+)[\'"`]'
									).exec(fullContent);
									if (tableMatch) {
										targetTableName = tableMatch[1];
									}
								}
								field.target = {
									kind: 'thunk',
									resolve: () => ({ name: targetTableName, tableName: targetTableName })
								};
							}
						}
					}
				}
			}

			// Extract relation from fluent relation API
			const relationMatch = fieldDef.match(/relation\s*\.\s*(\w+)\s*\(/);
			if (relationMatch) {
				field.kind = relationMatch[1];

				const fullMatch = fieldDef.match(
					/relation\s*\.\s*\w+\s*\(\s*(?:\(\s*\)\s*=>|function\s*\(\s*\)\s*\{?\s*return)?\s*([a-zA-Z0-9_.]+)\s*\}?(?:\s*,\s*(\{[\s\S]*?\}))?\s*\)/
				);
				if (fullMatch) {
					const targetVar = fullMatch[1];
					const optionsRaw = fullMatch[2];

					if (targetVar.startsWith('auth.')) {
						const authKey = targetVar.split('.')[1];
						field.target = () => ({ __omniSystem: true, key: authKey, name: authKey });
					} else {
						let targetTableName = targetVar.replace(/Schema$/i, '');
						if (!targetTableName.endsWith('s')) targetTableName += 's';

						if (fullContent) {
							const tableMatch = new RegExp(
								targetVar + '\\s*=\\s*defineSchema\\s*\\(\\s*[\'"`]([^\'"`]+)[\'"`]'
							).exec(fullContent);
							if (tableMatch) {
								targetTableName = tableMatch[1];
							}
						}

						field.target = () => ({ name: targetTableName });
					}

					if (optionsRaw) {
						const viaMatch = optionsRaw.match(/via:\s*['"`]([^'"`]+)['"`]/);
						if (viaMatch) {
							field.options = { ...field.options, via: viaMatch[1] };
						}
						const sourceKeyMatch = optionsRaw.match(/sourceKey:\s*['"`]([^'"`]+)['"`]/);
						if (sourceKeyMatch) {
							field.options = { ...field.options, sourceKey: sourceKeyMatch[1] };
						}
						const targetKeyMatch = optionsRaw.match(/targetKey:\s*['"`]([^'"`]+)['"`]/);
						if (targetKeyMatch) {
							field.options = { ...field.options, targetKey: targetKeyMatch[1] };
						}
						const throughMatch = optionsRaw.match(
							/through:\s*(?:\(\s*\)\s*=>|function\s*\(\s*\)\s*\{?\s*return)?\s*([a-zA-Z0-9_]+)/
						);
						if (throughMatch) {
							const pivotVar = throughMatch[1];
							let pivotTableName = pivotVar.replace(/Schema$/i, '');
							if (!pivotTableName.endsWith('s')) pivotTableName += 's';
							if (fullContent) {
								const tableMatch = new RegExp(
									pivotVar + '\\s*=\\s*defineSchema\\s*\\(\\s*[\'"`]([^\'"`]+)[\'"`]'
								).exec(fullContent);
								if (tableMatch) {
									pivotTableName = tableMatch[1];
								}
							}
							field.options = { ...field.options, through: () => ({ name: pivotTableName }) };
						}
					}
				}
			}

			// Extract boolean properties (standard object literal)
			const booleanProps = ['primary', 'required', 'unique', 'hidden', 'computed', 'optional'];
			for (const prop of booleanProps) {
				if (new RegExp(`${prop}:\\s*true`).test(fieldDef)) {
					field[prop] = true;
				}
			}

			// Extract numeric properties
			const lengthMatch = fieldDef.match(/length:\s*(\d+)/);
			if (lengthMatch) field.length = parseInt(lengthMatch[1]);

			// Extract default values
			const defaultMatch = fieldDef.match(
				/default:\s*(?:(['"`])((?:\\.|(?!\1)[\s\S])*?)\1|([^,}\n]+))/
			);
			if (defaultMatch) {
				if (defaultMatch[2] !== undefined) {
					field.default = defaultMatch[2];
				} else {
					const defaultValue = defaultMatch[3].trim();
					if (defaultValue === 'true') field.default = true;
					else if (defaultValue === 'false') field.default = false;
					else if (/^\d+$/.test(defaultValue)) field.default = parseInt(defaultValue);
					else field.default = defaultValue;
				}
			}

			// Extract arrays (like values for enums)
			const valuesMatch = fieldDef.match(/values:\s*\[([\s\S]*?)\]/);
			if (valuesMatch) {
				const valuesStr = valuesMatch[1].trim();

				// This regex handles quoted strings that may contain commas.
				const valueRegex = /(?:['"`])([^'"`]+)(?:['"`])/g;
				let match;
				const values = [];
				while ((match = valueRegex.exec(valuesStr)) !== null) {
					values.push(match[1]);
				}
				field.values = values;
			}

			// Extract validation object
			const validationMatch = fieldDef.match(/validation:\s*\{([^}]+)\}/);
			if (validationMatch) {
				field.validation = this.parseValidationObject(validationMatch[1]);
			}

			// Extract hash property
			const hashMatch = fieldDef.match(/hash:\s*['"`](\w+)['"`]/);
			if (hashMatch) field.hash = hashMatch[1];
		} catch (error) {
			console.warn(`Error parsing field definition: ${fieldDef}`, error);
		}

		return field;
	}

	private parseValidationObject(validationStr: string): any {
		const validation: any = {};

		try {
			// Parse min/max
			const minMatch = validationStr.match(/min:\s*(\d+)/);
			if (minMatch) validation.min = parseInt(minMatch[1]);

			const maxMatch = validationStr.match(/max:\s*(\d+)/);
			if (maxMatch) validation.max = parseInt(maxMatch[1]);

			// Parse message
			const messageMatch = validationStr.match(/message:\s*['"`]([^'"`]+)['"`]/);
			if (messageMatch) validation.message = messageMatch[1];

			// Parse boolean flags
			if (validationStr.includes('requireUppercase: true')) validation.requireUppercase = true;
			if (validationStr.includes('requireNumbers: true')) validation.requireNumbers = true;
		} catch (error) {
			console.warn('Error parsing validation object:', error);
		}

		return validation;
	}

	private extractConfig(configContent: string): any {
		const config: any = {
			timestamps: true, // default
			fillable: 'auto',
			hidden: 'auto'
		};

		if (!configContent.trim()) {
			return config;
		}

		try {
			// Parse basic config properties
			if (configContent.includes('timestamps: false')) config.timestamps = false;
			if (configContent.includes('softDeletes: true')) config.softDeletes = true;

			// Parse realtime config
			if (configContent.includes('realtime:')) {
				config.realtime = { enabled: true, events: [], channels: [] };
			}

			// Parse indexes
			const indexMatch = configContent.match(/indexes:\s*\[([\s\S]*?)\]/);
			if (indexMatch) {
				config.indexes = [];
				// Simple parsing for now - could be enhanced
			}
		} catch (error) {
			console.warn('Error parsing config:', error);
		}

		return config;
	}
}

/**
 * AST-based parser implementation
 */
export class ASTSchemaParser implements ISchemaParser {
	private sourceFile: ts.SourceFile | null = null;
	private checker: ts.TypeChecker | null = null;
	private filePath: string = '';

	constructor(private config: SchemaConfig) {}

	async parseSchemas(filePath: string): Promise<Schema[]> {
		this.filePath = filePath;

		try {
			const fileContent = readFileSync(filePath, 'utf-8');

			// Create a simple source file without a full program to avoid module resolution issues
			this.sourceFile = ts.createSourceFile(
				filePath,
				fileContent,
				ts.ScriptTarget.ES2020,
				true,
				ts.ScriptKind.TS
			);

			if (!this.sourceFile) {
				throw new Error(`Could not parse file: ${filePath}`);
			}

			return this.extractSchemas();
		} catch (error) {
			if (error instanceof IndexWhereValidationError) throw error;
			console.warn(`Failed to parse schema file ${filePath}:`, error);

			// Fallback to regex if enabled
			if (this.config.parsing?.fallbackToRegex) {
				if (this.config.dev?.logLevel === 'debug') {
					console.log(`Falling back to regex parsing for ${filePath}`);
				}
				const regexParser = new RegexSchemaParser(this.config);
				return await regexParser.parseSchemas(filePath);
			}

			return [];
		}
	}

	/**
	 * Extract schema definitions from the AST
	 */
	private extractSchemas(): Schema[] {
		if (!this.sourceFile) return [];

		const schemas: Schema[] = [];

		const visit = (node: ts.Node) => {
			// Look for variable declarations with defineSchema calls
			if (ts.isVariableDeclaration(node) && node.initializer) {
				const schema = this.parseSchemaDeclaration(node);
				if (schema) {
					schemas.push(schema);
				}
			}

			ts.forEachChild(node, visit);
		};

		ts.forEachChild(this.sourceFile, visit);
		return schemas;
	}

	/**
	 * Parse a schema declaration node
	 */
	private parseSchemaDeclaration(node: ts.VariableDeclaration): Schema | null {
		if (!node.initializer || !ts.isCallExpression(node.initializer)) {
			return null;
		}

		const callExpr = node.initializer;

		// Check if it's a defineSchema call
		if (!this.isDefineSchemaCall(callExpr)) {
			return null;
		}

		const args = callExpr.arguments;
		if (args.length < 2) {
			return null;
		}

		try {
			// Extract schema name from first argument
			const nameArg = args[0];
			const schemaName = this.extractStringLiteral(nameArg);
			if (!schemaName) {
				return null;
			}

			// Extract fields from second argument
			const fieldsArg = args[1];
			const rawFields = this.parseFieldsObject(fieldsArg);

			const fields: Record<string, any> = {};
			const relations: Record<string, any> = {};

			for (const [key, def] of Object.entries(rawFields)) {
				if ((def as any).kind) {
					relations[key] = def;
				} else {
					fields[key] = def;
				}
			}

			// Extract config from third argument (optional)
			const configArg = args[2];
			const config = configArg ? this.parseConfigObject(configArg) : {};

			return {
				name: schemaName,
				fields,
				relations,
				config,
				filePath: this.filePath
			};
		} catch (error) {
			if (error instanceof IndexWhereValidationError) throw error;
			console.warn(`Error parsing schema declaration in ${this.filePath}:`, error);
			return null;
		}
	}

	/**
	 * Check if a call expression is a defineSchema call
	 */
	private isDefineSchemaCall(callExpr: ts.CallExpression): boolean {
		const expression = callExpr.expression;

		if (ts.isIdentifier(expression)) {
			return expression.text === 'defineSchema';
		}

		if (ts.isPropertyAccessExpression(expression)) {
			return ts.isIdentifier(expression.name) && expression.name.text === 'defineSchema';
		}

		return false;
	}

	/**
	 * Extract string literal value
	 */
	private extractStringLiteral(node: ts.Node): string | null {
		if (ts.isStringLiteral(node)) {
			return node.text;
		}
		return null;
	}

	/**
	 * Parse fields object literal
	 */
	private parseFieldsObject(node: ts.Node): Record<string, FieldDefinition> {
		const fields: Record<string, FieldDefinition> = {};

		if (!ts.isObjectLiteralExpression(node)) {
			return fields;
		}

		for (const property of node.properties) {
			if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name)) {
				const fieldName = property.name.text;
				const fieldDef = this.parseFieldDefinition(property.initializer);
				if (fieldDef) {
					fields[fieldName] = fieldDef;
				}
			}
		}

		return fields;
	}

	/**
	 * Parse a field definition object
	 */
	private parseFieldDefinition(node: ts.Node): FieldDefinition | null {
		const fieldDef: any = {};

		if (ts.isCallExpression(node) || ts.isPropertyAccessExpression(node)) {
			let text = node.getText(this.sourceFile);

			// Resolve local helper functions (e.g. `id: pk()`, `orgId: orgId().required()`)
			let baseCall: ts.CallExpression | null = null;
			let curr: ts.Node = node;
			while (ts.isCallExpression(curr) || ts.isPropertyAccessExpression(curr)) {
				if (ts.isCallExpression(curr)) {
					if (ts.isIdentifier(curr.expression)) {
						baseCall = curr;
						break;
					}
					curr = curr.expression;
				} else if (ts.isPropertyAccessExpression(curr)) {
					curr = curr.expression;
				} else {
					break;
				}
			}

			if (baseCall && ts.isIdentifier(baseCall.expression) && this.sourceFile) {
				const helperName = baseCall.expression.text;
				if (helperName !== 'field' && helperName !== 'relation') {
					for (const stmt of this.sourceFile.statements) {
						if (ts.isVariableStatement(stmt)) {
							for (const decl of stmt.declarationList.declarations) {
								if (
									ts.isIdentifier(decl.name) &&
									decl.name.text === helperName &&
									decl.initializer
								) {
									if (ts.isArrowFunction(decl.initializer) && decl.initializer.body) {
										const helperText = decl.initializer.body.getText(this.sourceFile);
										const baseCallText = baseCall.getText(this.sourceFile);
										text = text.replace(baseCallText, helperText);
										break;
									}
								}
							}
						}
					}
				}
			}

			// Extract type from fluent field API
			const fluentTypeMatch = text.match(/field\s*\.\s*(\w+)\s*\(/);
			if (fluentTypeMatch) {
				fieldDef.type = fluentTypeMatch[1];
				if (text.includes('.primaryKey()')) fieldDef.primary = true;
				if (text.includes('.required()')) fieldDef.required = true;
				if (text.includes('.unique()')) fieldDef.unique = true;
				if (text.includes('.optional()')) fieldDef.optional = true;
				if (text.includes('.defaultRandom()')) fieldDef.defaultRandom = true;
				if (text.includes('withTimezone')) fieldDef.withTimezone = true;
				// timestamptz implies withTimezone
				if (fluentTypeMatch[1] === 'timestamptz') fieldDef.withTimezone = true;
				if (text.includes('.hidden()')) fieldDef.hidden = true;

				if (fieldDef.type === 'reference') {
					const stringMatch = text.match(/field\s*\.\s*reference\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/);
					if (stringMatch) {
						fieldDef.target = { kind: 'system', key: stringMatch[1] };
					} else {
						const thunkMatch = text.match(
							/field\s*\.\s*reference\s*\(\s*(?:\(\s*\)\s*=>|function\s*\(\s*\)\s*\{?\s*return)?\s*([a-zA-Z0-9_.]+)\s*\}?\s*\)/
						);
						if (thunkMatch) {
							const targetIdentifier = thunkMatch[1];
							if (targetIdentifier.startsWith('auth.')) {
								const authKey = targetIdentifier.split('.')[1];
								fieldDef.target = { kind: 'system', key: authKey };
							} else {
								let targetTableName = targetIdentifier.replace(/Schema$/i, '');
								if (!targetTableName.endsWith('s')) targetTableName += 's';
								if (this.sourceFile) {
									const sourceCode = this.sourceFile.getFullText();
									const tableMatch = new RegExp(
										targetIdentifier + '\\s*=\\s*defineSchema\\s*\\(\\s*[\'"`]([^\'"`]+)[\'"`]'
									).exec(sourceCode);
									if (tableMatch) {
										targetTableName = tableMatch[1];
									}
								}
								fieldDef.target = {
									kind: 'thunk',
									resolve: () => ({ name: targetTableName, tableName: targetTableName })
								};
							}
						}
					}
				}

				return fieldDef as FieldDefinition;
			}

			// Extract relation from fluent relation API
			const relationMatch = text.match(/relation\s*\.\s*(\w+)\s*\(/);
			if (relationMatch) {
				fieldDef.kind = relationMatch[1];

				const fullMatch = text.match(
					/relation\s*\.\s*\w+\s*\(\s*(?:\(\s*\)\s*=>|function\s*\(\s*\)\s*\{?\s*return)?\s*([a-zA-Z0-9_.]+)\s*\}?(?:\s*,\s*(\{[\s\S]*?\}))?\s*\)/
				);
				if (fullMatch) {
					const targetVar = fullMatch[1];
					const optionsRaw = fullMatch[2];

					if (targetVar.startsWith('auth.')) {
						const authKey = targetVar.split('.')[1];
						fieldDef.target = () => ({ __omniSystem: true, key: authKey, name: authKey });
					} else {
						let targetTableName = targetVar.replace(/Schema$/i, '');
						if (!targetTableName.endsWith('s')) targetTableName += 's';

						if (this.sourceFile) {
							const sourceCode = this.sourceFile.getFullText();
							const tableMatch = new RegExp(
								targetVar + '\\s*=\\s*defineSchema\\s*\\(\\s*[\'"`]([^\'"`]+)[\'"`]'
							).exec(sourceCode);
							if (tableMatch) {
								targetTableName = tableMatch[1];
							}
						}

						fieldDef.target = () => ({ name: targetTableName });
					}

					if (optionsRaw) {
						const viaMatch = optionsRaw.match(/via:\s*['"`]([^'"`]+)['"`]/);
						if (viaMatch) {
							fieldDef.options = { ...fieldDef.options, via: viaMatch[1] };
						}
						const sourceKeyMatch = optionsRaw.match(/sourceKey:\s*['"`]([^'"`]+)['"`]/);
						if (sourceKeyMatch) {
							fieldDef.options = { ...fieldDef.options, sourceKey: sourceKeyMatch[1] };
						}
						const targetKeyMatch = optionsRaw.match(/targetKey:\s*['"`]([^'"`]+)['"`]/);
						if (targetKeyMatch) {
							fieldDef.options = { ...fieldDef.options, targetKey: targetKeyMatch[1] };
						}
						const throughMatch = optionsRaw.match(
							/through:\s*(?:\(\s*\)\s*=>|function\s*\(\s*\)\s*\{?\s*return)?\s*([a-zA-Z0-9_]+)/
						);
						if (throughMatch) {
							const pivotVar = throughMatch[1];
							let pivotTableName = pivotVar.replace(/Schema$/i, '');
							if (!pivotTableName.endsWith('s')) pivotTableName += 's';
							if (this.sourceFile) {
								const sourceCode = this.sourceFile.getFullText();
								const tableMatch = new RegExp(
									pivotVar + '\\s*=\\s*defineSchema\\s*\\(\\s*[\'"`]([^\'"`]+)[\'"`]'
								).exec(sourceCode);
								if (tableMatch) {
									pivotTableName = tableMatch[1];
								}
							}
							fieldDef.options = { ...fieldDef.options, through: () => ({ name: pivotTableName }) };
						}
					}
				}

				return fieldDef as any;
			}
		}

		if (!ts.isObjectLiteralExpression(node)) {
			return null;
		}

		const objDef: Partial<FieldDefinition> = {};

		for (const property of node.properties) {
			if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name)) {
				const propName = property.name.text;
				const value = this.parsePropertyValue(property.initializer);

				switch (propName) {
					case 'type':
						if (typeof value === 'string') {
							objDef.type = value as any;
						}
						break;
					case 'primary':
					case 'required':
					case 'unique':
					case 'hidden':
					case 'computed':
					case 'optional':
						if (typeof value === 'boolean') {
							(objDef as any)[propName] = value;
						}
						break;
					case 'length':
						if (typeof value === 'number') {
							objDef.length = value;
						}
						break;
					case 'default':
						objDef.default = value;
						break;
					case 'values':
						if (Array.isArray(value)) {
							objDef.values = value as string[];
						}
						break;
					case 'validation':
						if (typeof value === 'object' && value !== null) {
							objDef.validation = value;
						}
						break;
					case 'hash':
						if (typeof value === 'string') {
							objDef.hash = value as 'bcrypt' | 'argon2';
						}
						break;
					case 'storage':
						if (typeof value === 'object' && value !== null) {
							objDef.storage = value as any;
						}
						break;
					case 'get':
						// For computed properties, we'll store the function as text
						if (
							ts.isFunctionExpression(property.initializer) ||
							ts.isArrowFunction(property.initializer)
						) {
							objDef.get = this.extractFunctionText(property.initializer);
						}
						break;
				}
			}
		}

		// Ensure type is present
		if (!objDef.type) {
			return null;
		}

		return objDef as FieldDefinition;
	}

	/**
	 * Parse config object literal
	 */
	private parseConfigObject(node: ts.Node): Partial<SchemaConfig> {
		const config: Partial<SchemaConfig> = {};

		if (!ts.isObjectLiteralExpression(node)) {
			return config;
		}

		for (const property of node.properties) {
			if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name)) {
				const propName = property.name.text;
				const value = this.parsePropertyValue(property.initializer);

				switch (propName) {
					case 'timestamps':
					case 'softDeletes':
						if (typeof value === 'boolean') {
							(config as any)[propName] = value;
						}
						break;
					case 'indexes':
						if (Array.isArray(value)) {
							config.indexes = value;
						}
						break;
					case 'fillable':
					case 'hidden':
						if (typeof value === 'string' || Array.isArray(value)) {
							(config as any)[propName] = value;
						}
						break;
					case 'validation':
						if (typeof value === 'object' && value !== null) {
							config.validation = value;
						}
						break;
					case 'realtime':
						if (typeof value === 'object' && value !== null) {
							config.realtime = value;
						}
						break;
				}
			}
		}

		return config;
	}

	/**
	 * Parse property value from AST node
	 */
	private parsePropertyValue(node: ts.Node): any {
		if (ts.isStringLiteral(node)) {
			return node.text;
		}

		if (ts.isNumericLiteral(node)) {
			return Number(node.text);
		}

		if (node.kind === ts.SyntaxKind.TrueKeyword) {
			return true;
		}

		if (node.kind === ts.SyntaxKind.FalseKeyword) {
			return false;
		}

		if (node.kind === ts.SyntaxKind.NullKeyword) {
			return null;
		}

		if (ts.isArrayLiteralExpression(node)) {
			return node.elements.map((element) => this.parsePropertyValue(element));
		}

		if (ts.isObjectLiteralExpression(node)) {
			const obj: any = {};
			for (const property of node.properties) {
				if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name)) {
					obj[property.name.text] = this.parsePropertyValue(property.initializer);
				}
			}
			return obj;
		}

		// Parse index-where helper calls like isNull('deletedAt') / and(...)
		if (ts.isCallExpression(node)) {
			const callee = node.expression;
			const name = ts.isIdentifier(callee) ? callee.text : undefined;
			if (name && INDEX_WHERE_OPS.has(name)) {
				const args = node.arguments.map((a) => this.parsePropertyValue(a));
				if (name === 'and' || name === 'or') {
					if (args.length === 0) {
						throw new IndexWhereValidationError(`${name}() expects at least one predicate`);
					}
					if (!args.every(isIndexWhereExpr)) {
						throw new IndexWhereValidationError(`${name}() only accepts index where predicates`);
					}
					return { $op: name, args };
				}
				if (name === 'isNull' || name === 'isNotNull') {
					if (args.length !== 1) {
						throw new IndexWhereValidationError(`${name}() expects exactly 1 field argument`);
					}
					return { $op: name, field: requireWhereField(args[0], name) };
				}
				if (args.length !== 2) {
					throw new IndexWhereValidationError(
						`${name}() expects exactly 2 arguments: field and value`
					);
				}
				if (!isWhereValue(args[1])) {
					throw new IndexWhereValidationError(`${name}() value must be a scalar or null`);
				}
				return { $op: name, field: requireWhereField(args[0], name), value: args[1] };
			}
			return node.getText(this.sourceFile);
		}

		if (ts.isNoSubstitutionTemplateLiteral(node)) {
			return node.text;
		}

		// Handle sql`...` tagged template (raw SQL escape hatch) as a string
		if (ts.isTaggedTemplateExpression(node)) {
			const tag = ts.isIdentifier(node.tag) ? node.tag.text : '';
			if (tag === 'sql') {
				const tpl = node.template;
				if (ts.isNoSubstitutionTemplateLiteral(tpl)) return tpl.text;
				return tpl.getText(this.sourceFile);
			}
			return node.getText(this.sourceFile);
		}

		// For template literals, identifiers, etc., return string representation
		if (ts.isTemplateExpression(node) || ts.isIdentifier(node)) {
			return node.getText(this.sourceFile);
		}

		return undefined;
	}

	/**
	 * Extract function text for computed properties
	 */
	private extractFunctionText(node: ts.FunctionExpression | ts.ArrowFunction): any {
		// Return a simple representation for now
		// In a full implementation, we might evaluate or transform the function
		return node.getText(this.sourceFile);
	}
}

/**
 * Parser factory that creates the appropriate parser based on configuration
 */
export class ParserFactory {
	static createParser(config: SchemaConfig): ISchemaParser {
		const strategy = config.parsing?.strategy || 'ast'; // Default to ast since regex parsing is brittle for complex nested schemas

		switch (strategy) {
			case 'regex':
				return new RegexSchemaParser(config);
			case 'ast':
			default:
				return new ASTSchemaParser(config);
		}
	}
}
