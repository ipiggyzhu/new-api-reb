package common

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestCompactTransportJSON(t *testing.T) {
	got, err := CompactTransportJSON([]byte(`[18446744073709551615,0.50e-2,"\u003c\u0026\u003e","\\u003c","中文",null,false]`))
	require.NoError(t, err)
	assert.Equal(t, `[18446744073709551615,0.50e-2,"<&>","\\u003c","中文",null,false]`, string(got))
	for _, invalid := range []string{"", "{", "true false"} {
		_, err := CompactTransportJSON([]byte(invalid))
		require.Error(t, err)
	}
}

func TestJsonRawMessageToString(t *testing.T) {
	tests := []struct {
		name string
		data json.RawMessage
		want string
	}{
		{
			name: "object",
			data: json.RawMessage(`{"city":"Paris","days":0,"strict":false}`),
			want: `{"city":"Paris","days":0,"strict":false}`,
		},
		{
			name: "string",
			data: json.RawMessage(`"{\"city\":\"Paris\",\"days\":0,\"strict\":false}"`),
			want: `{"city":"Paris","days":0,"strict":false}`,
		},
		{
			name: "null",
			data: json.RawMessage(`null`),
			want: "",
		},
		{
			name: "empty",
			data: nil,
			want: "",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			require.Equal(t, tt.want, JsonRawMessageToString(tt.data))
		})
	}
}
