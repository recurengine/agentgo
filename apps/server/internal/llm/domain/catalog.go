package domain

// Catalog 是服务端内嵌的只读供应商预设目录。
type Catalog struct {
	Presets      []Preset      `json:"presets"`
	UsageRecipes []UsageRecipe `json:"usageRecipes"`
}

// UsageRecipe 是目录下发的声明式用量查询规则；DefinitionJSON 为完整规则声明。
type UsageRecipe struct {
	RecipeID       string `json:"recipeId"`
	SchemaVersion  int32  `json:"schemaVersion"`
	Label          string `json:"label"`
	DefinitionJSON string `json:"definitionJson"`
}

// Preset 是一个厂商或中转站的预设配置。
type Preset struct {
	PresetID       string   `json:"presetId"`
	Name           string   `json:"name"`
	Category       string   `json:"category"`
	WebsiteURL     string   `json:"websiteUrl"`
	APIKeyURL      string   `json:"apiKeyUrl"`
	Keywords       []string `json:"keywords"`
	Regions        []Region `json:"regions"`
	Models         []Model  `json:"models"`
	DefaultModelID string   `json:"defaultModelId"`
	DefaultEffort  string   `json:"defaultEffort"`
	FamilyID       string   `json:"familyId"`
	FamilyName     string   `json:"familyName"`
	VariantLabel   string   `json:"variantLabel"`
}

// Region 是预设下的一个地区及其协议端点。
type Region struct {
	RegionID  string     `json:"regionId"`
	Name      string     `json:"name"`
	Endpoints []Endpoint `json:"endpoints"`
}

// Endpoint 是某个协议的上游端点配置。
type Endpoint struct {
	Protocol      string            `json:"protocol"`
	BaseURL       string            `json:"baseUrl"`
	AuthStyle     string            `json:"authStyle"`
	AuthHeader    string            `json:"authHeader"`
	Headers       map[string]string `json:"headers"`
	Query         map[string]string `json:"query"`
	ExtraBodyJSON string            `json:"extraBodyJson"`
	AllowLoopback bool              `json:"allowLoopback"`
}

// Model 是预设提供的默认模型。
type Model struct {
	ModelID         string       `json:"modelId"`
	UpstreamModelID string       `json:"upstreamModelId"`
	Capabilities    Capabilities `json:"capabilities"`
	Bindings        []Binding    `json:"bindings"`
}

// Capabilities 描述模型能力。
type Capabilities struct {
	ToolCalling   bool     `json:"toolCalling"`
	Vision        bool     `json:"vision"`
	Reasoning     bool     `json:"reasoning"`
	ContextWindow int64    `json:"contextWindow"`
	EffortLevels  []string `json:"effortLevels"`
}

// Binding 是模型在某个协议上的上游模型 ID。
type Binding struct {
	Protocol        string `json:"protocol"`
	UpstreamModelID string `json:"upstreamModelId"`
}
