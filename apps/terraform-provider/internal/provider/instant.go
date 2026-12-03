package provider

import (
	"context"
	"fmt"
	"time"

	"github.com/hashicorp/terraform-plugin-framework-timetypes/timetypes"
	"github.com/hashicorp/terraform-plugin-framework/attr"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/types/basetypes"
	"github.com/hashicorp/terraform-plugin-go/tftypes"
)

// instantType is RFC 3339 compared by instant: the API may echo a timestamp
// in UTC that was configured with another offset, and timetypes.RFC3339
// keeps the offset when it compares.
type instantType struct {
	timetypes.RFC3339Type
}

var (
	_ basetypes.StringTypable                    = instantType{}
	_ basetypes.StringValuableWithSemanticEquals = instantValue{}
)

func (instantType) String() string { return "provider.instantType" }

func (instantType) ValueType(context.Context) attr.Value { return instantValue{} }

func (t instantType) Equal(o attr.Type) bool {
	_, ok := o.(instantType)
	return ok
}

func (t instantType) ValueFromString(ctx context.Context, in basetypes.StringValue) (basetypes.StringValuable, diag.Diagnostics) {
	return instantValue{RFC3339: timetypes.RFC3339{StringValue: in}}, nil
}

func (t instantType) ValueFromTerraform(ctx context.Context, in tftypes.Value) (attr.Value, error) {
	value, err := t.StringType.ValueFromTerraform(ctx, in)
	if err != nil {
		return nil, err
	}
	stringValue, ok := value.(basetypes.StringValue)
	if !ok {
		return nil, fmt.Errorf("unexpected value type of %T", value)
	}
	valuable, diags := t.ValueFromString(ctx, stringValue)
	if diags.HasError() {
		return nil, fmt.Errorf("unexpected error converting StringValue to StringValuable: %v", diags)
	}
	return valuable, nil
}

type instantValue struct {
	timetypes.RFC3339
}

func (instantValue) Type(context.Context) attr.Type { return instantType{} }

func (v instantValue) Equal(o attr.Value) bool {
	other, ok := o.(instantValue)
	return ok && v.StringValue.Equal(other.StringValue)
}

func (v instantValue) StringSemanticEquals(_ context.Context, newValuable basetypes.StringValuable) (bool, diag.Diagnostics) {
	var diags diag.Diagnostics
	newValue, ok := newValuable.(instantValue)
	if !ok {
		diags.AddError("Semantic Equality Check Error", fmt.Sprintf("expected %T, got %T", v, newValuable))
		return false, diags
	}
	current, errCurrent := time.Parse(time.RFC3339Nano, v.ValueString())
	next, errNext := time.Parse(time.RFC3339Nano, newValue.ValueString())
	if errCurrent != nil || errNext != nil {
		return false, diags
	}
	return current.Equal(next), diags
}

func newInstantNull() instantValue {
	return instantValue{RFC3339: timetypes.NewRFC3339Null()}
}

func newInstantValue(s string) instantValue {
	return instantValue{RFC3339: timetypes.NewRFC3339ValueMust(s)}
}
