package provider

import (
	"fmt"
	"math"
	"regexp"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/attr"
	dschema "github.com/hashicorp/terraform-plugin-framework/datasource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/boolplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/float64planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/int64planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/mapplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/objectplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"
)

type attrMode int

const (
	modeRequired attrMode = iota
	modeOptional
	modeComputed
	modeOptionalComputed
)

func (m attrMode) required() bool { return m == modeRequired }
func (m attrMode) optional() bool { return m == modeOptional || m == modeOptionalComputed }
func (m attrMode) computed() bool { return m == modeComputed || m == modeOptionalComputed }

// propAttr binds one Terraform attribute to one key of the resource's JSON properties.
type propAttr struct {
	name    string
	json    string
	codec   codec
	mode    attrMode
	replace bool
	// volatile marks a computed value that changes on update, so the plan cannot assume the prior one.
	volatile bool
	desc     string
	oneOf    []string
}

func (p propAttr) stable() bool { return p.mode.computed() && !p.volatile }

// codec converts between a JSON property value and a Terraform value, and
// builds the schema attribute for it, so a resource is described by a table.
type codec interface {
	attrType() attr.Type
	fromAPI(v any) (attr.Value, error)
	// toAPI returns false for a null or unknown value, which is never sent.
	toAPI(v attr.Value) (any, bool)
	resourceAttr(p propAttr) schema.Attribute
	dataAttr(p propAttr) dschema.Attribute
}

func stringValidators(p propAttr) []validator.String {
	if len(p.oneOf) == 0 {
		return nil
	}
	return []validator.String{stringvalidator.OneOf(p.oneOf...)}
}

func stringModifiers(p propAttr) []planmodifier.String {
	var out []planmodifier.String
	if p.replace {
		out = append(out, stringplanmodifier.RequiresReplace())
	}
	if p.stable() {
		out = append(out, stringplanmodifier.UseStateForUnknown())
	}
	return out
}

type stringCodec struct{}

func (stringCodec) attrType() attr.Type { return types.StringType }

func (stringCodec) fromAPI(v any) (attr.Value, error) {
	switch s := v.(type) {
	case nil:
		return types.StringNull(), nil
	case string:
		return types.StringValue(s), nil
	}
	return nil, fmt.Errorf("expected a string, got %T", v)
}

func (stringCodec) toAPI(v attr.Value) (any, bool) {
	s, ok := v.(types.String)
	if !ok || s.IsNull() || s.IsUnknown() {
		return nil, false
	}
	return s.ValueString(), true
}

func (stringCodec) resourceAttr(p propAttr) schema.Attribute {
	return schema.StringAttribute{
		Description:   p.desc,
		Required:      p.mode.required(),
		Optional:      p.mode.optional(),
		Computed:      p.mode.computed(),
		PlanModifiers: stringModifiers(p),
		Validators:    stringValidators(p),
	}
}

func (stringCodec) dataAttr(p propAttr) dschema.Attribute {
	return dschema.StringAttribute{Description: p.desc, Computed: true}
}

type timeCodec struct{}

func (timeCodec) attrType() attr.Type { return instantType{} }

func (timeCodec) fromAPI(v any) (attr.Value, error) {
	switch s := v.(type) {
	case nil:
		return newInstantNull(), nil
	case string:
		return newInstantValue(s), nil
	}
	return nil, fmt.Errorf("expected a timestamp, got %T", v)
}

func (timeCodec) toAPI(v attr.Value) (any, bool) {
	t, ok := v.(instantValue)
	if !ok || t.IsNull() || t.IsUnknown() {
		return nil, false
	}
	return t.ValueString(), true
}

func (timeCodec) resourceAttr(p propAttr) schema.Attribute {
	return schema.StringAttribute{
		CustomType:    instantType{},
		Description:   p.desc,
		Required:      p.mode.required(),
		Optional:      p.mode.optional(),
		Computed:      p.mode.computed(),
		PlanModifiers: stringModifiers(p),
	}
}

func (timeCodec) dataAttr(p propAttr) dschema.Attribute {
	return dschema.StringAttribute{CustomType: instantType{}, Description: p.desc, Computed: true}
}

type int64Codec struct{}

func (int64Codec) attrType() attr.Type { return types.Int64Type }

func (int64Codec) fromAPI(v any) (attr.Value, error) {
	switch n := v.(type) {
	case nil:
		return types.Int64Null(), nil
	case float64:
		if n != math.Trunc(n) {
			return nil, fmt.Errorf("expected an integer, got %v", n)
		}
		return types.Int64Value(int64(n)), nil
	}
	return nil, fmt.Errorf("expected a number, got %T", v)
}

func (int64Codec) toAPI(v attr.Value) (any, bool) {
	n, ok := v.(types.Int64)
	if !ok || n.IsNull() || n.IsUnknown() {
		return nil, false
	}
	return n.ValueInt64(), true
}

func (int64Codec) resourceAttr(p propAttr) schema.Attribute {
	var mods []planmodifier.Int64
	if p.replace {
		mods = append(mods, int64planmodifier.RequiresReplace())
	}
	if p.stable() {
		mods = append(mods, int64planmodifier.UseStateForUnknown())
	}
	return schema.Int64Attribute{
		Description:   p.desc,
		Required:      p.mode.required(),
		Optional:      p.mode.optional(),
		Computed:      p.mode.computed(),
		PlanModifiers: mods,
	}
}

func (int64Codec) dataAttr(p propAttr) dschema.Attribute {
	return dschema.Int64Attribute{Description: p.desc, Computed: true}
}

type float64Codec struct{}

func (float64Codec) attrType() attr.Type { return types.Float64Type }

func (float64Codec) fromAPI(v any) (attr.Value, error) {
	switch n := v.(type) {
	case nil:
		return types.Float64Null(), nil
	case float64:
		return types.Float64Value(n), nil
	}
	return nil, fmt.Errorf("expected a number, got %T", v)
}

func (float64Codec) toAPI(v attr.Value) (any, bool) {
	n, ok := v.(types.Float64)
	if !ok || n.IsNull() || n.IsUnknown() {
		return nil, false
	}
	return n.ValueFloat64(), true
}

func (float64Codec) resourceAttr(p propAttr) schema.Attribute {
	var mods []planmodifier.Float64
	if p.replace {
		mods = append(mods, float64planmodifier.RequiresReplace())
	}
	if p.stable() {
		mods = append(mods, float64planmodifier.UseStateForUnknown())
	}
	return schema.Float64Attribute{
		Description:   p.desc,
		Required:      p.mode.required(),
		Optional:      p.mode.optional(),
		Computed:      p.mode.computed(),
		PlanModifiers: mods,
	}
}

func (float64Codec) dataAttr(p propAttr) dschema.Attribute {
	return dschema.Float64Attribute{Description: p.desc, Computed: true}
}

type boolCodec struct{}

func (boolCodec) attrType() attr.Type { return types.BoolType }

func (boolCodec) fromAPI(v any) (attr.Value, error) {
	switch b := v.(type) {
	case nil:
		return types.BoolNull(), nil
	case bool:
		return types.BoolValue(b), nil
	}
	return nil, fmt.Errorf("expected a boolean, got %T", v)
}

func (boolCodec) toAPI(v attr.Value) (any, bool) {
	b, ok := v.(types.Bool)
	if !ok || b.IsNull() || b.IsUnknown() {
		return nil, false
	}
	return b.ValueBool(), true
}

func (boolCodec) resourceAttr(p propAttr) schema.Attribute {
	var mods []planmodifier.Bool
	if p.replace {
		mods = append(mods, boolplanmodifier.RequiresReplace())
	}
	if p.stable() {
		mods = append(mods, boolplanmodifier.UseStateForUnknown())
	}
	return schema.BoolAttribute{
		Description:   p.desc,
		Required:      p.mode.required(),
		Optional:      p.mode.optional(),
		Computed:      p.mode.computed(),
		PlanModifiers: mods,
	}
}

func (boolCodec) dataAttr(p propAttr) dschema.Attribute {
	return dschema.BoolAttribute{Description: p.desc, Computed: true}
}

// stringListCodec is an ordered list of strings, such as a command's argv.
type stringListCodec struct{}

func (stringListCodec) attrType() attr.Type { return types.ListType{ElemType: types.StringType} }

func (stringListCodec) fromAPI(v any) (attr.Value, error) {
	if v == nil {
		return types.ListNull(types.StringType), nil
	}
	items, ok := v.([]any)
	if !ok {
		return nil, fmt.Errorf("expected an array, got %T", v)
	}
	out := make([]attr.Value, 0, len(items))
	for i, item := range items {
		s, ok := item.(string)
		if !ok {
			return nil, fmt.Errorf("[%d]: expected a string, got %T", i, item)
		}
		out = append(out, types.StringValue(s))
	}
	return types.ListValueMust(types.StringType, out), nil
}

func (stringListCodec) toAPI(v attr.Value) (any, bool) {
	l, ok := v.(types.List)
	if !ok || l.IsNull() || l.IsUnknown() {
		return nil, false
	}
	out := make([]string, 0, len(l.Elements()))
	for _, element := range l.Elements() {
		s, ok := element.(types.String)
		if !ok || s.IsNull() || s.IsUnknown() {
			return nil, false
		}
		out = append(out, s.ValueString())
	}
	return out, true
}

func (stringListCodec) resourceAttr(p propAttr) schema.Attribute {
	return schema.ListAttribute{
		ElementType: types.StringType,
		Description: p.desc,
		Required:    p.mode.required(),
		Optional:    p.mode.optional(),
		Computed:    p.mode.computed(),
	}
}

func (stringListCodec) dataAttr(p propAttr) dschema.Attribute {
	return dschema.ListAttribute{ElementType: types.StringType, Description: p.desc, Computed: true}
}

// objectCodec is a nested JSON object whose fields are described like top-level properties.
type objectCodec struct {
	fields []propAttr
}

func (o objectCodec) attrTypes() map[string]attr.Type {
	out := make(map[string]attr.Type, len(o.fields))
	for _, f := range o.fields {
		out[f.name] = f.codec.attrType()
	}
	return out
}

func (o objectCodec) attrType() attr.Type { return types.ObjectType{AttrTypes: o.attrTypes()} }

func (o objectCodec) fromAPI(v any) (attr.Value, error) {
	if v == nil {
		return types.ObjectNull(o.attrTypes()), nil
	}
	m, ok := v.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("expected an object, got %T", v)
	}
	values := make(map[string]attr.Value, len(o.fields))
	for _, f := range o.fields {
		value, err := f.codec.fromAPI(m[f.json])
		if err != nil {
			return nil, fmt.Errorf("%s: %w", f.json, err)
		}
		values[f.name] = value
	}
	return types.ObjectValueMust(o.attrTypes(), values), nil
}

func (o objectCodec) toAPI(v attr.Value) (any, bool) {
	obj, ok := v.(types.Object)
	if !ok || obj.IsNull() || obj.IsUnknown() {
		return nil, false
	}
	attrs := obj.Attributes()
	out := map[string]any{}
	for _, f := range o.fields {
		if value, ok := f.codec.toAPI(attrs[f.name]); ok {
			out[f.json] = value
		}
	}
	return out, true
}

func (o objectCodec) resourceAttr(p propAttr) schema.Attribute {
	nested := make(map[string]schema.Attribute, len(o.fields))
	for _, f := range o.fields {
		nested[f.name] = f.codec.resourceAttr(f)
	}
	var mods []planmodifier.Object
	if p.replace {
		mods = append(mods, objectplanmodifier.RequiresReplace())
	}
	if p.stable() {
		mods = append(mods, objectplanmodifier.UseStateForUnknown())
	}
	return schema.SingleNestedAttribute{
		Description:   p.desc,
		Required:      p.mode.required(),
		Optional:      p.mode.optional(),
		Computed:      p.mode.computed(),
		Attributes:    nested,
		PlanModifiers: mods,
	}
}

func (o objectCodec) dataAttr(p propAttr) dschema.Attribute {
	nested := make(map[string]dschema.Attribute, len(o.fields))
	for _, f := range o.fields {
		nested[f.name] = f.codec.dataAttr(f)
	}
	return dschema.SingleNestedAttribute{Description: p.desc, Computed: true, Attributes: nested}
}

// settingsCodec maps the settings document, `{ KEY: { kind, ... } }`, onto a
// map of strings: plain values as themselves and references in the platform's
// `@vault(vault/secret)` / `@resource(name).property` / `${...}` notation.
type settingsCodec struct{}

func (settingsCodec) attrType() attr.Type { return types.MapType{ElemType: types.StringType} }

func (settingsCodec) fromAPI(v any) (attr.Value, error) {
	if v == nil {
		return types.MapNull(types.StringType), nil
	}
	m, ok := v.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("expected an object, got %T", v)
	}
	out := make(map[string]attr.Value, len(m))
	for key, raw := range m {
		text, err := formatSetting(raw)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", key, err)
		}
		out[key] = types.StringValue(text)
	}
	return types.MapValueMust(types.StringType, out), nil
}

func (settingsCodec) toAPI(v attr.Value) (any, bool) {
	m, ok := v.(types.Map)
	if !ok || m.IsNull() || m.IsUnknown() {
		return nil, false
	}
	out := make(map[string]any, len(m.Elements()))
	for key, element := range m.Elements() {
		s, ok := element.(types.String)
		if !ok || s.IsNull() || s.IsUnknown() {
			continue
		}
		out[key] = parseSetting(s.ValueString())
	}
	return out, true
}

func (settingsCodec) resourceAttr(p propAttr) schema.Attribute {
	var mods []planmodifier.Map
	if p.stable() {
		mods = append(mods, mapplanmodifier.UseStateForUnknown())
	}
	return schema.MapAttribute{
		ElementType:   types.StringType,
		Description:   p.desc,
		Required:      p.mode.required(),
		Optional:      p.mode.optional(),
		Computed:      p.mode.computed(),
		Sensitive:     true,
		PlanModifiers: mods,
	}
}

func (settingsCodec) dataAttr(p propAttr) dschema.Attribute {
	return dschema.MapAttribute{ElementType: types.StringType, Description: p.desc, Computed: true, Sensitive: true}
}

const (
	vaultNamePattern  = `[a-z][a-z0-9-]{1,62}`
	secretNamePattern = `[a-z0-9][a-z0-9-]{0,126}`
)

var referenceProperties = []string{"connectionString", "host", "port", "database", "username", "password", "keyPrefix"}

var (
	vaultReference    = regexp.MustCompile(`^@vault\((` + vaultNamePattern + `)/(` + secretNamePattern + `)\)$`)
	resourceReference = regexp.MustCompile(`^@resource\((` + vaultNamePattern + `)\)\.(` + strings.Join(referenceProperties, "|") + `)$`)
	templateToken     = regexp.MustCompile(`\$\{@resource\(` + vaultNamePattern + `\)\.(?:` + strings.Join(referenceProperties, "|") + `)\}`)
)

func parseSetting(raw string) map[string]any {
	if m := vaultReference.FindStringSubmatch(raw); m != nil {
		return map[string]any{"kind": "vault", "vault": m[1], "secret": m[2]}
	}
	if m := resourceReference.FindStringSubmatch(raw); m != nil {
		return map[string]any{"kind": "resource", "resource": m[1], "property": m[2]}
	}
	if templateToken.MatchString(raw) {
		return map[string]any{"kind": "template", "template": raw}
	}
	return map[string]any{"kind": "plain", "value": raw}
}

func formatSetting(raw any) (string, error) {
	m, ok := raw.(map[string]any)
	if !ok {
		return "", fmt.Errorf("expected a setting object, got %T", raw)
	}
	str := func(key string) string { s, _ := m[key].(string); return s }
	switch kind := str("kind"); kind {
	case "plain":
		return str("value"), nil
	case "vault":
		return "@vault(" + str("vault") + "/" + str("secret") + ")", nil
	case "resource":
		return "@resource(" + str("resource") + ")." + str("property"), nil
	case "template":
		return str("template"), nil
	default:
		return "", fmt.Errorf("unknown setting kind %q", kind)
	}
}
